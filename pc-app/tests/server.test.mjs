import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { Phone2PcServer } from '../dist-electron/server.js';

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'phone2pc-test-'));
}

test('Phone2PcServer rejects invalid PIN and accepts valid PIN + file upload/download + video frames', async (t) => {
  const downloadDir = createTempDir();
  const receivedFrames = [];
  const server = new Phone2PcServer({
    port: 0,
    discoveryPort: 0,
    downloadDir,
    onVideoFrame: (buf) => receivedFrames.push(Buffer.from(buf)),
  });

  await server.start();
  t.after(async () => {
    await server.stop();
    fs.rmSync(downloadDir, { recursive: true, force: true });
  });

  const port = server.getPort();
  const pin = server.getPin();
  assert.match(pin, /^\d{6}$/);

  // 1. Invalid PIN should fail authentication
  await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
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

  // 2. Valid PIN connects, receives sessionToken, forwards video frames, uploads & downloads files
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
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

  // 4. Phone -> PC upload over HTTP
  const uploadPayload = Buffer.from('Hello from Android Phone2PC!');
  const uploadRes = await fetch(
    `http://127.0.0.1:${port}/api/files/upload?token=${ack.sessionToken}&name=hello.txt&size=${uploadPayload.length}`,
    {
      method: 'POST',
      body: uploadPayload,
    }
  );
  assert.equal(uploadRes.status, 200);
  const uploadJson = await uploadRes.json();
  assert.equal(uploadJson.ok, true);
  assert.equal(fs.readFileSync(uploadJson.savedPath, 'utf8'), 'Hello from Android Phone2PC!');

  // 5. PC -> Phone download over HTTP
  const srcFile = path.join(downloadDir, 'sample-from-pc.bin');
  fs.writeFileSync(srcFile, 'PC-TO-PHONE-CONTENT');

  const incomingPromise = new Promise((resolve) => {
    ws.once('message', (data) => resolve(JSON.parse(data.toString())));
  });
  const transfer = server.sendFileToPhone(srcFile);
  assert.ok(transfer);

  const incomingMsg = await incomingPromise;
  assert.equal(incomingMsg.type, 'file_incoming');
  assert.equal(incomingMsg.fileName, 'sample-from-pc.bin');

  const dlRes = await fetch(`http://127.0.0.1:${port}${incomingMsg.downloadPath}`);
  assert.equal(dlRes.status, 200);
  const dlText = await dlRes.text();
  assert.equal(dlText, 'PC-TO-PHONE-CONTENT');

  ws.close();
});
