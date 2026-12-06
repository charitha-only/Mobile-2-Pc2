import assert from 'node:assert/strict';
import dgram from 'node:dgram';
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

test('Phone2PcServer end-to-end: UDP discovery, PIN lockout, TLS, status, clipboard, controls, video & file transfers', async (t) => {
  const downloadDir = createTempDir();
  const certDir = createTempDir();
  const receivedFrames = [];
  const receivedClipboards = [];
  const statusUpdates = [];

  const discoveryPort = 46789;
  const server = new Phone2PcServer({
    port: 0,
    discoveryPort,
    downloadDir,
    certDir,
    onVideoFrame: (buf) => receivedFrames.push(Buffer.from(buf)),
  });

  server.on('phone_clipboard', (txt) => receivedClipboards.push(txt));
  server.on('device_status', (dev) => statusUpdates.push(dev));

  await server.start();
  t.after(async () => {
    await server.stop();
    fs.rmSync(downloadDir, { recursive: true, force: true });
    fs.rmSync(certDir, { recursive: true, force: true });
  });

  const port = server.getPort();
  const pairing = server.getPairingInfo();
  const pin = server.getPin();
  assert.match(pin, /^\d{6}$/);
  assert.match(server.getCertSha256(), /^[0-9a-f]{64}$/);
  assert.ok(pairing.qrPayload.includes(pairing.certSha256));

  // 1. UDP Discovery beacon test
  const beacon = await new Promise((resolve, reject) => {
    const udp = dgram.createSocket('udp4');
    const timer = setTimeout(() => {
      udp.close();
      reject(new Error('UDP discovery timed out'));
    }, 3000);
    udp.on('message', (msg) => {
      clearTimeout(timer);
      udp.close();
      resolve(JSON.parse(msg.toString('utf8')));
    });
    const probe = Buffer.from('PHONE2PC_DISCOVER', 'utf8');
    udp.send(probe, 0, probe.length, discoveryPort, '127.0.0.1');
  });
  assert.equal(beacon.type, 'pc_beacon');
  assert.equal(beacon.port, port);
  assert.equal(beacon.certSha256, server.getCertSha256());

  // 2. Invalid PIN lockout after 5 attempts + regeneratePin reset
  for (let i = 0; i < 6; i++) {
    const res = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`wss://127.0.0.1:${port}/ws`, { rejectUnauthorized: false });
      let ackMsg = null;
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'hello', pin: '000000', deviceName: 'BadPhone' }));
      });
      ws.on('message', (data) => {
        ackMsg = JSON.parse(data.toString());
      });
      ws.on('close', (code) => resolve({ code, ackMsg }));
      ws.on('error', reject);
    });
    assert.equal(res.code, 4003);
    assert.equal(res.ackMsg?.ok, false);
    if (i === 5) {
      assert.match(res.ackMsg?.reason || '', /Too many invalid PIN attempts/);
    }
  }

  const freshPin = server.regeneratePin();
  assert.match(freshPin, /^\d{6}$/);

  // 3. Valid PIN connects over WSS & receives sessionToken
  const ws = new WebSocket(`wss://127.0.0.1:${port}/ws`, { rejectUnauthorized: false });
  const ack = await new Promise((resolve, reject) => {
    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          type: 'hello',
          pin: freshPin,
          deviceName: 'Pixel Test',
          model: 'Pixel 8',
          androidVersion: '15',
          screenWidth: 1080,
          screenHeight: 2400,
          batteryLevel: 85,
          isCharging: false,
          accessibilityEnabled: true,
          remoteControlAllowed: true,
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

  // 4. Status updates (remoteControlAllowed toggle + streamMode change) & Clipboard sync
  ws.send(JSON.stringify({ type: 'status', remoteControlAllowed: false, streamMode: 'jpeg', batteryLevel: 84 }));
  ws.send(JSON.stringify({ type: 'clipboard_update', text: 'Copied from Android' }));
  await new Promise((r) => setTimeout(r, 50));

  assert.equal(server.getConnectedDevice()?.remoteControlAllowed, false);
  assert.equal(server.getConnectedDevice()?.streamMode, 'jpeg');
  assert.equal(receivedClipboards[0], 'Copied from Android');
  assert.ok(statusUpdates.length >= 1);

  // 5. PC -> Phone control commands (touch, nav, text_input, clipboard_set, stream_control)
  const phoneReceived = [];
  ws.on('message', (data) => phoneReceived.push(JSON.parse(data.toString())));

  assert.equal(server.sendControl({ type: 'touch', action: 'tap', x: 0.5, y: 0.5 }), true);
  assert.equal(server.sendControl({ type: 'nav', action: 'home' }), true);
  assert.equal(server.sendControl({ type: 'text_input', action: 'type', text: 'abc' }), true);
  assert.equal(server.sendControl({ type: 'clipboard_set', text: 'From PC' }), true);
  assert.equal(server.sendControl({ type: 'stream_control', action: 'set_quality', mode: 'jpeg', maxSize: 720 }), true);

  await new Promise((r) => setTimeout(r, 50));
  assert.equal(phoneReceived.length, 5);
  assert.deepEqual(
    phoneReceived.map((m) => m.type),
    ['touch', 'nav', 'text_input', 'clipboard_set', 'stream_control']
  );

  // 6. Binary video frame forwarding (H.264 + JPEG)
  const mockH264 = Buffer.from([1, 1, 0x04, 0x38, 0x09, 0x60, 0, 0, 0, 0, 0, 0, 0, 1, 0xaa, 0xbb]);
  const mockJpeg = Buffer.from([2, 1, 0x02, 0xd0, 0x05, 0x00, 0, 0, 0, 0, 0, 0, 0, 2, 0xff, 0xd8]);
  ws.send(mockH264);
  ws.send(mockJpeg);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(receivedFrames.length, 2);
  assert.deepEqual(receivedFrames[0], mockH264);
  assert.deepEqual(receivedFrames[1], mockJpeg);

  // 7. Phone -> PC upload over HTTPS (Bearer header enforced)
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

  // 8. PC -> Phone download over HTTPS with Bearer token
  const srcFile = path.join(downloadDir, 'sample-from-pc.bin');
  fs.writeFileSync(srcFile, 'PC-TO-PHONE-TLS-CONTENT');

  const transfer = server.sendFileToPhone(srcFile);
  assert.ok(transfer);
  await new Promise((r) => setTimeout(r, 50));
  const incomingMsg = phoneReceived.find((m) => m.type === 'file_incoming');
  assert.ok(incomingMsg);
  assert.equal(incomingMsg.fileName, 'sample-from-pc.bin');
  assert.ok(!incomingMsg.downloadPath.includes('token='));

  const dlRes = await httpsRequest(`https://127.0.0.1:${port}${incomingMsg.downloadPath}`, {
    headers: { Authorization: `Bearer ${ack.sessionToken}` },
  });
  assert.equal(dlRes.status, 200);
  assert.equal(dlRes.body.toString('utf8'), 'PC-TO-PHONE-TLS-CONTENT');

  // 9. Disconnect rotates PIN
  const pinBeforeDisconnect = server.getPin();
  const closedPromise = new Promise((resolve) => ws.once('close', resolve));
  server.disconnectDevice(true);
  await closedPromise;
  // Wait briefly for close handler
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(server.getConnectedDevice(), null);
  assert.match(server.getPin(), /^\d{6}$/);
  assert.notEqual(server.getPin(), pinBeforeDisconnect);
});
