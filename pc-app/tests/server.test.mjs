import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { Phone2PcServer } from '../dist-electron/server.js';

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'phone2pc-test-'));
}

function httpsRequest(urlString, options = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      urlString,
      {
        method: options.method || 'GET',
        rejectUnauthorized: false,
        headers: options.headers || {},
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

test('Phone2PcServer enforces TLS + PIN auth, rejects invalid PIN, forwards video frames, and transfers files', async (t) => {
  const downloadDir = createTempDir();
  const certDir = createTempDir();
  const receivedFrames = [];
  const server = new Phone2PcServer({
    port: 0,
    discoveryPort: 0,
    downloadDir,
    certDir,
    onVideoFrame: (buf) => receivedFrames.push(Buffer.from(buf)),
  });

  await server.start();
  t.after(async () => {
    await server.stop();
    fs.rmSync(downloadDir, { recursive: true, force: true });
    fs.rmSync(certDir, { recursive: true, force: true });
  });

  const port = server.getPort();
  const pin = server.getPin();
  assert.match(pin, /^\d{6}$/);
  assert.match(server.getCertSha256(), /^[0-9a-f]{64}$/);

  // 1. Invalid PIN should fail authentication
  await new Promise((resolve, reject) => {
    const ws = new WebSocket(`wss://127.0.0.1:${port}/ws`, { rejectUnauthorized: false });
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'hello', pin: '000000', deviceName: 'BadPhone' }));
    });
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      assert.equal(msg.type, 'hello_ack');
      assert.equal(msg.ok, false);
    });
    ws.on('close', (code) => {
      assert.equal(code, 4003);
      resolve();
    });
    ws.on('error', reject);
  });

  // 2. Valid PIN connects over WSS, receives sessionToken, forwards video frames, uploads & downloads over HTTPS
  const ws = new WebSocket(`wss://127.0.0.1:${port}/ws`, { rejectUnauthorized: false });
  const ack = await new Promise((resolve, reject) => {
    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          type: 'hello',
          pin,
          deviceName: 'Pixel Test',
          model: 'Pixel 8',
          androidVersion: '15',
          screenWidth: 1080,
          screenHeight: 2400,
          batteryLevel: 85,
          isCharging: false,
          accessibilityEnabled: true,
          projectionActive: true,
        })
      );
    });
    ws.on('message', (data) => resolve(JSON.parse(data.toString())));
    ws.on('error', reject);
  });

  assert.equal(ack.ok, true);
  assert.ok(ack.sessionToken);
  assert.equal(server.getConnectedDevice()?.deviceName, 'Pixel Test');

  // 3. Binary video frame forwarding
  const mockFrame = Buffer.from([1, 1, 0x04, 0x38, 0x09, 0x60, 0, 0, 0, 0, 0, 0, 0, 1, 0xaa, 0xbb]);
  ws.send(mockFrame);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(receivedFrames.length, 1);
  assert.deepEqual(receivedFrames[0], mockFrame);

  // 4. Phone -> PC upload over HTTPS (Authorization header; query-param token rejected)
  const uploadPayload = Buffer.from('Hello from TLS Phone2PC!');
  const unauthRes = await httpsRequest(
    `https://127.0.0.1:${port}/api/files/upload?token=${ack.sessionToken}&name=bad.txt&size=${uploadPayload.length}`,
    { method: 'POST', body: uploadPayload }
  );
  assert.equal(unauthRes.status, 401);

  const uploadRes = await httpsRequest(
    `https://127.0.0.1:${port}/api/files/upload?name=hello.txt&size=${uploadPayload.length}`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${ack.sessionToken}` },
      body: uploadPayload,
    }
  );
  assert.equal(uploadRes.status, 200);
  const uploadJson = JSON.parse(uploadRes.body.toString('utf8'));
  assert.equal(uploadJson.ok, true);
  assert.equal(fs.readFileSync(uploadJson.savedPath, 'utf8'), 'Hello from TLS Phone2PC!');

  // 5. PC -> Phone download over HTTPS with Bearer token
  const srcFile = path.join(downloadDir, 'sample-from-pc.bin');
  fs.writeFileSync(srcFile, 'PC-TO-PHONE-TLS-CONTENT');

  const incomingPromise = new Promise((resolve) => {
    ws.once('message', (data) => resolve(JSON.parse(data.toString())));
  });
  const transfer = server.sendFileToPhone(srcFile);
  assert.ok(transfer);

  const incomingMsg = await incomingPromise;
  assert.equal(incomingMsg.type, 'file_incoming');
  assert.equal(incomingMsg.fileName, 'sample-from-pc.bin');
  assert.ok(!incomingMsg.downloadPath.includes('token='));

  const dlRes = await httpsRequest(`https://127.0.0.1:${port}${incomingMsg.downloadPath}`, {
    headers: { Authorization: `Bearer ${ack.sessionToken}` },
  });
  assert.equal(dlRes.status, 200);
  assert.equal(dlRes.body.toString('utf8'), 'PC-TO-PHONE-TLS-CONTENT');

  ws.close();
});
