import crypto from 'node:crypto';
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { URL } from 'node:url';
import { generate as generateSelfSigned } from 'selfsigned';
import { WebSocket, WebSocketServer } from 'ws';

export interface DeviceInfo {
  deviceName: string;
  model: string;
  androidVersion: string;
  screenWidth: number;
  screenHeight: number;
  batteryLevel: number;
  isCharging: boolean;
  accessibilityEnabled: boolean;
  remoteControlAllowed?: boolean;
  projectionActive: boolean;
  streamMode?: 'h264' | 'jpeg';
  remoteIp?: string;
}

export interface TransferProgress {
  transferId: string;
  direction: 'pc_to_phone' | 'phone_to_pc';
  fileName: string;
  bytesTransferred: number;
  totalBytes: number;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  savedPath?: string;
  error?: string;
}

export interface ServerConfig {
  port?: number;
  discoveryPort?: number;
  downloadDir: string;
  certDir?: string;
  onVideoFrame?: (frame: Buffer) => void;
}

interface OutgoingFile {
  transferId: string;
  filePath: string;
  fileName: string;
  fileSize: number;
}

interface TlsBundle {
  key: string;
  cert: string;
  sha256: string;
}

export function getLocalIPv4Addresses(): string[] {
  const interfaces = os.networkInterfaces();
  const candidates: { address: string; priority: number }[] = [];

  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    const lower = name.toLowerCase();
    const isVirtual =
      lower.includes('virtual') ||
      lower.includes('vethernet') ||
      lower.includes('wsl') ||
      lower.includes('vmware') ||
      lower.includes('vbox') ||
      lower.includes('docker') ||
      lower.includes('loopback') ||
      lower.includes('tailscale') ||
      lower.includes('zerotier') ||
      lower.includes('hamachi') ||
      lower.includes('radmin') ||
      lower.includes('wireguard') ||
      lower.includes('tun') ||
      lower.includes('tap');

    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (addr.address.startsWith('169.254.')) continue;
      let priority = isVirtual ? 3 : 1;
      if (!isVirtual && (lower.includes('wi-fi') || lower.includes('wlan') || lower.includes('ethernet'))) {
        priority = 0;
      }
      candidates.push({ address: addr.address, priority });
    }
  }

  candidates.sort((a, b) => a.priority - b.priority);
  return candidates.map((c) => c.address);
}

export function sanitizeFileName(rawName: string): string {
  const base = path.basename(rawName || 'file');
  const cleaned = base.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim();
  return cleaned.length > 0 ? cleaned : `file_${Date.now()}`;
}

export function resolveUniqueFilePath(dir: string, fileName: string): string {
  const safe = sanitizeFileName(fileName);
  const ext = path.extname(safe);
  const stem = ext ? safe.slice(0, -ext.length) : safe;
  let candidate = path.join(dir, safe);
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem} (${counter})${ext}`);
    counter++;
  }
  return candidate;
}

function computeCertSha256(certPem: string): string {
  const x509 = new crypto.X509Certificate(certPem);
  return x509.fingerprint256.replace(/:/g, '').toLowerCase();
}

export class Phone2PcServer extends EventEmitter {
  private httpsServer: https.Server | null = null;
  private wss: WebSocketServer | null = null;
  private udpSocket: dgram.Socket | null = null;

  private port: number;
  private discoveryPort: number;
  private downloadDir: string;
  private certDir?: string;
  private onVideoFrame?: (frame: Buffer) => void;

  private pin: string;
  private tlsBundle: TlsBundle | null = null;
  private sessionToken: string | null = null;
  private activeSocket: WebSocket | null = null;
  private connectedDevice: DeviceInfo | null = null;
  private outgoingFiles = new Map<string, OutgoingFile>();

  // PIN brute-force protection & auto-rotation
  private failedPinAttempts = 0;
  private pinLockedUntil = 0;
  private wsHeartbeatTimer: NodeJS.Timeout | null = null;
  private outgoingCleanupTimer: NodeJS.Timeout | null = null;
  private pinRotateTimer: NodeJS.Timeout | null = null;
  private socketAlive = false;

  constructor(config: ServerConfig) {
    super();
    this.port = config.port ?? 45678;
    this.discoveryPort = config.discoveryPort ?? 45679;
    this.downloadDir = config.downloadDir;
    this.certDir = config.certDir;
    this.onVideoFrame = config.onVideoFrame;
    this.pin = this.generatePin();
  }

  private generatePin(): string {
    return crypto.randomInt(100000, 999999).toString();
  }

  public getPin(): string {
    return this.pin;
  }

  public regeneratePin(): string {
    this.pin = this.generatePin();
    this.failedPinAttempts = 0;
    this.pinLockedUntil = 0;
    this.emit('pairing_updated', this.getPairingInfo());
    return this.pin;
  }

  public setDownloadDir(dir: string): void {
    this.downloadDir = dir;
    fs.mkdirSync(this.downloadDir, { recursive: true });
  }

  public getDownloadDir(): string {
    return this.downloadDir;
  }

  public getPort(): number {
    return this.port;
  }

  public getCertSha256(): string {
    return this.tlsBundle?.sha256 ?? '';
  }

  public getConnectedDevice(): DeviceInfo | null {
    return this.connectedDevice;
  }

  public getPairingInfo() {
    const ips = getLocalIPv4Addresses();
    const certSha256 = this.tlsBundle?.sha256 ?? '';
    return {
      name: os.hostname(),
      ips,
      port: this.port,
      pin: this.pin,
      certSha256,
      qrPayload: JSON.stringify({
        v: 2,
        name: os.hostname(),
        ips,
        port: this.port,
        pin: this.pin,
        certSha256,
      }),
    };
  }

  private async ensureTlsCertificate(): Promise<TlsBundle> {
    if (this.certDir) {
      fs.mkdirSync(this.certDir, { recursive: true });
      const keyPath = path.join(this.certDir, 'server.key.pem');
      const certPath = path.join(this.certDir, 'server.cert.pem');
      if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
        try {
          const key = fs.readFileSync(keyPath, 'utf8');
          const cert = fs.readFileSync(certPath, 'utf8');
          const x509 = new crypto.X509Certificate(cert);
          const validTo = Date.parse(x509.validTo);
          if (!Number.isNaN(validTo) && validTo > Date.now() + 7 * 24 * 3600 * 1000) {
            return { key, cert, sha256: computeCertSha256(cert) };
          }
        } catch {
          // Regenerate invalid/expired cert
        }
      }
    }

    const ips = getLocalIPv4Addresses();
    const altNames: { type: 2 | 7; value?: string; ip?: string }[] = [
      { type: 2, value: 'localhost' },
      { type: 2, value: os.hostname() },
      { type: 7, ip: '127.0.0.1' },
    ];
    for (const ip of ips) {
      altNames.push({ type: 7, ip });
    }

    const generated = await generateSelfSigned(
      [
        { name: 'commonName', value: `Phone2PC-${os.hostname()}` },
        { name: 'organizationName', value: 'Phone2PC Local TLS' },
      ],
      {
        keySize: 2048,
        algorithm: 'sha256',
        notAfterDate: new Date(Date.now() + 3650 * 24 * 3600 * 1000),
        extensions: [
          { name: 'basicConstraints', cA: false },
          { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
          { name: 'extKeyUsage', serverAuth: true },
          { name: 'subjectAltName', altNames },
        ],
      }
    );

    const sha256 = computeCertSha256(generated.cert);
    if (this.certDir) {
      fs.writeFileSync(path.join(this.certDir, 'server.key.pem'), generated.private, { mode: 0o600 });
      fs.writeFileSync(path.join(this.certDir, 'server.cert.pem'), generated.cert, { mode: 0o644 });
    }

    return { key: generated.private, cert: generated.cert, sha256 };
  }

  public async start(): Promise<void> {
    fs.mkdirSync(this.downloadDir, { recursive: true });
    this.tlsBundle = await this.ensureTlsCertificate();

    this.httpsServer = https.createServer(
      {
        key: this.tlsBundle.key,
        cert: this.tlsBundle.cert,
      },
      (req, res) => {
        this.handleHttpRequest(req, res).catch((err) => {
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : 'Server error' }));
          }
        });
      }
    );

    this.wss = new WebSocketServer({ server: this.httpsServer, path: '/ws', maxPayload: 32 * 1024 * 1024 });
    this.wss.on('connection', (ws, req) => this.handleWsConnection(ws, req));

    this.wsHeartbeatTimer = setInterval(() => {
      if (!this.activeSocket || this.activeSocket.readyState !== WebSocket.OPEN) return;
      if (!this.socketAlive) {
        this.activeSocket.terminate();
        return;
      }
      this.socketAlive = false;
      this.activeSocket.ping();
    }, 10_000);

    this.outgoingCleanupTimer = setInterval(() => {
      const cutoff = Date.now() - 15 * 60 * 1000;
      for (const [id, item] of this.outgoingFiles.entries()) {
        if ((item as OutgoingFile & { createdAt?: number }).createdAt && (item as OutgoingFile & { createdAt: number }).createdAt < cutoff) {
          this.outgoingFiles.delete(id);
        }
      }
    }, 60_000);

    // Auto-rotate unpaired pairing PIN every 5 minutes so stale QR/PINs expire
    this.pinRotateTimer = setInterval(() => {
      if (!this.activeSocket) {
        this.regeneratePin();
      }
    }, 5 * 60 * 1000);

    await new Promise<void>((resolve, reject) => {
      const server = this.httpsServer!;
      server.once('error', reject);
      server.listen(this.port, '0.0.0.0', () => {
        server.off('error', reject);
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          this.port = addr.port;
        }
        resolve();
      });
    });

    await this.startUdpDiscovery();
    this.emit('pairing_updated', this.getPairingInfo());
  }

  private async startUdpDiscovery(): Promise<void> {
    if (this.discoveryPort <= 0) return;
    return new Promise((resolve) => {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sock.on('error', (err) => {
        this.emit('log', `UDP discovery notice: ${err.message}`);
        try {
          sock.close();
        } catch {
          // ignore
        }
        this.udpSocket = null;
        resolve();
      });

      sock.on('message', (msg, rinfo) => {
        const text = msg.toString('utf8').trim();
        if (text === 'PHONE2PC_DISCOVER') {
          const beacon = JSON.stringify({
            type: 'pc_beacon',
            name: os.hostname(),
            ips: getLocalIPv4Addresses(),
            port: this.port,
            certSha256: this.tlsBundle?.sha256 ?? '',
            requiresPin: true,
          });
          const buf = Buffer.from(beacon, 'utf8');
          sock.send(buf, 0, buf.length, rinfo.port, rinfo.address);
        }
      });

      sock.bind(this.discoveryPort, '0.0.0.0', () => {
        try {
          sock.setBroadcast(true);
        } catch {
          // ignore
        }
        this.udpSocket = sock;
        resolve();
      });
    });
  }

  public async stop(): Promise<void> {
    if (this.wsHeartbeatTimer) {
      clearInterval(this.wsHeartbeatTimer);
      this.wsHeartbeatTimer = null;
    }
    if (this.outgoingCleanupTimer) {
      clearInterval(this.outgoingCleanupTimer);
      this.outgoingCleanupTimer = null;
    }
    if (this.pinRotateTimer) {
      clearInterval(this.pinRotateTimer);
      this.pinRotateTimer = null;
    }

    if (this.activeSocket) {
      try {
        this.activeSocket.close(1000, 'Server stopping');
      } catch {
        // ignore
      }
      this.activeSocket = null;
    }

    if (this.udpSocket) {
      await new Promise<void>((resolve) => {
        this.udpSocket!.close(() => resolve());
      });
      this.udpSocket = null;
    }

    if (this.wss) {
      await new Promise<void>((resolve) => {
        this.wss!.close(() => resolve());
      });
      this.wss = null;
    }

    if (this.httpsServer) {
      await new Promise<void>((resolve) => {
        this.httpsServer!.close(() => resolve());
      });
      this.httpsServer = null;
    }
  }

  private verifyPinConstantTime(supplied: string): boolean {
    if (!/^\d{6}$/.test(supplied)) return false;
    const a = Buffer.from(supplied, 'utf8');
    const b = Buffer.from(this.pin, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  private handleWsConnection(ws: WebSocket, req: http.IncomingMessage): void {
    let authenticated = false;
    const remoteIp = req.socket.remoteAddress?.replace(/^::ffff:/, '') || 'unknown';

    const authTimeout = setTimeout(() => {
      if (!authenticated && ws.readyState === WebSocket.OPEN) {
        ws.close(4001, 'Authentication timeout');
      }
    }, 10000);

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        if (!authenticated) return;
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        this.onVideoFrame?.(buf);
        return;
      }

      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString('utf8'));
      } catch {
        return;
      }

      if (!authenticated) {
        if (msg.type === 'hello') {
          if (Date.now() < this.pinLockedUntil) {
            ws.send(JSON.stringify({ type: 'hello_ack', ok: false, reason: 'Too many invalid PIN attempts. Wait 15s.' }));
            ws.close(4003, 'PIN locked');
            return;
          }

          const suppliedPin = String(msg.pin ?? '').trim();
          if (!this.verifyPinConstantTime(suppliedPin)) {
            this.failedPinAttempts += 1;
            if (this.failedPinAttempts >= 5) {
              this.pinLockedUntil = Date.now() + 15_000;
              this.failedPinAttempts = 0;
            }
            ws.send(JSON.stringify({ type: 'hello_ack', ok: false, reason: 'Invalid pairing PIN' }));
            ws.close(4003, 'Invalid PIN');
            return;
          }

          this.failedPinAttempts = 0;
          clearTimeout(authTimeout);
          authenticated = true;

          if (this.activeSocket && this.activeSocket !== ws && this.activeSocket.readyState === WebSocket.OPEN) {
            this.activeSocket.close(1000, 'Replaced by new connection');
          }

          this.activeSocket = ws;
          this.socketAlive = true;
          ws.on('pong', () => {
            if (this.activeSocket === ws) this.socketAlive = true;
          });
          this.sessionToken = crypto.randomBytes(24).toString('hex');
          this.connectedDevice = {
            deviceName: String(msg.deviceName || 'Android Phone').slice(0, 64),
            model: String(msg.model || 'Unknown').slice(0, 64),
            androidVersion: String(msg.androidVersion || '').slice(0, 16),
            screenWidth: Number(msg.screenWidth || 1080),
            screenHeight: Number(msg.screenHeight || 2400),
            batteryLevel: Number(msg.batteryLevel ?? -1),
            isCharging: Boolean(msg.isCharging),
            accessibilityEnabled: Boolean(msg.accessibilityEnabled),
            remoteControlAllowed: msg.remoteControlAllowed !== undefined ? Boolean(msg.remoteControlAllowed) : true,
            projectionActive: Boolean(msg.projectionActive),
            remoteIp,
          };

          ws.send(
            JSON.stringify({
              type: 'hello_ack',
              ok: true,
              sessionToken: this.sessionToken,
              pcName: os.hostname(),
              httpPort: this.port,
            })
          );
          this.emit('device_connected', this.connectedDevice);
        }
        return;
      }

      switch (msg.type) {
        case 'status': {
          if (this.connectedDevice) {
            this.connectedDevice = {
              ...this.connectedDevice,
              batteryLevel: msg.batteryLevel !== undefined ? Number(msg.batteryLevel) : this.connectedDevice.batteryLevel,
              isCharging: msg.isCharging !== undefined ? Boolean(msg.isCharging) : this.connectedDevice.isCharging,
              screenWidth: msg.screenWidth !== undefined ? Number(msg.screenWidth) : this.connectedDevice.screenWidth,
              screenHeight: msg.screenHeight !== undefined ? Number(msg.screenHeight) : this.connectedDevice.screenHeight,
              accessibilityEnabled:
                msg.accessibilityEnabled !== undefined
                  ? Boolean(msg.accessibilityEnabled)
                  : this.connectedDevice.accessibilityEnabled,
              remoteControlAllowed:
                msg.remoteControlAllowed !== undefined
                  ? Boolean(msg.remoteControlAllowed)
                  : this.connectedDevice.remoteControlAllowed,
              projectionActive:
                msg.projectionActive !== undefined
                  ? Boolean(msg.projectionActive)
                  : this.connectedDevice.projectionActive,
              streamMode: (msg.streamMode as 'h264' | 'jpeg') || this.connectedDevice.streamMode,
            };
            this.emit('device_status', this.connectedDevice);
          }
          break;
        }
        case 'clipboard_update': {
          if (typeof msg.text === 'string' && msg.text.length <= 256_000) {
            this.emit('phone_clipboard', msg.text);
          }
          break;
        }
        case 'transfer_progress': {
          this.emit('transfer_progress', {
            transferId: String(msg.transferId || ''),
            direction: (msg.direction as 'pc_to_phone' | 'phone_to_pc') || 'pc_to_phone',
            fileName: String(msg.fileName || ''),
            bytesTransferred: Number(msg.bytesTransferred || 0),
            totalBytes: Number(msg.totalBytes || 0),
            status: (msg.status as TransferProgress['status']) || 'in_progress',
            error: msg.error ? String(msg.error) : undefined,
          } satisfies TransferProgress);
          break;
        }
        case 'ping': {
          ws.send(JSON.stringify({ type: 'pong', ts: msg.ts ?? Date.now() }));
          break;
        }
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimeout);
      if (this.activeSocket === ws) {
        this.activeSocket = null;
        this.sessionToken = null;
        this.connectedDevice = null;
        this.emit('device_disconnected');
      }
    });
  }

  public sendControl(payload: Record<string, unknown>): boolean {
    if (!this.activeSocket || this.activeSocket.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.activeSocket.send(JSON.stringify(payload));
    return true;
  }

  public disconnectDevice(rotatePin = true): void {
    if (this.activeSocket) {
      this.activeSocket.close(1000, 'Disconnected by user');
    }
    if (rotatePin) {
      this.regeneratePin();
    }
  }

  public sendFileToPhone(filePath: string): TransferProgress | null {
    if (!this.activeSocket || this.activeSocket.readyState !== WebSocket.OPEN || !this.sessionToken) {
      return null;
    }
    if (!fs.existsSync(filePath)) {
      return null;
    }

    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;

    const transferId = crypto.randomUUID();
    const fileName = path.basename(filePath);
    this.outgoingFiles.set(transferId, {
      transferId,
      filePath,
      fileName,
      fileSize: stat.size,
      createdAt: Date.now(),
    } as OutgoingFile & { createdAt: number });

    const downloadPath = `/api/files/download/${transferId}`;
    this.sendControl({
      type: 'file_incoming',
      transferId,
      fileName,
      fileSize: stat.size,
      downloadPath,
    });

    const initial: TransferProgress = {
      transferId,
      direction: 'pc_to_phone',
      fileName,
      bytesTransferred: 0,
      totalBytes: stat.size,
      status: 'pending',
    };
    this.emit('transfer_progress', initial);
    return initial;
  }

  private verifyToken(token: string | null): boolean {
    if (!this.sessionToken || !token) return false;
    const a = Buffer.from(token, 'utf8');
    const b = Buffer.from(this.sessionToken, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  private async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const parsed = new URL(req.url || '/', `https://${req.headers.host || 'localhost'}`);

    if (req.method === 'GET' && parsed.pathname === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, name: os.hostname(), port: this.port, tls: true }));
      return;
    }

    const authHeader = req.headers.authorization;
    const bearerToken =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : null;
    const headerToken = typeof req.headers['x-phone2pc-token'] === 'string' ? req.headers['x-phone2pc-token'] : null;
    const token = bearerToken || headerToken;
    if (!this.verifyToken(token)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
      return;
    }

    if (req.method === 'POST' && parsed.pathname === '/api/files/upload') {
      await this.handleFileUpload(req, res, parsed);
      return;
    }

    if (req.method === 'GET' && parsed.pathname.startsWith('/api/files/download/')) {
      const transferId = parsed.pathname.slice('/api/files/download/'.length);
      this.handleFileDownload(res, transferId);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'Not found' }));
  }

  private async handleFileUpload(req: http.IncomingMessage, res: http.ServerResponse, parsed: URL): Promise<void> {
    const rawName = parsed.searchParams.get('name') || `upload_${Date.now()}`;
    const totalBytes = Number(parsed.searchParams.get('size') || req.headers['content-length'] || 0);
    const transferId = parsed.searchParams.get('transferId') || crypto.randomUUID();
    const safeName = sanitizeFileName(rawName);
    fs.mkdirSync(this.downloadDir, { recursive: true });
    const destPath = resolveUniqueFilePath(this.downloadDir, safeName);

    const MAX_UPLOAD_BYTES = 4 * 1024 * 1024 * 1024; // 4 GB cap
    let bytesTransferred = 0;
    let lastEmitBytes = 0;

    this.emit('transfer_progress', {
      transferId,
      direction: 'phone_to_pc',
      fileName: path.basename(destPath),
      bytesTransferred: 0,
      totalBytes,
      status: 'in_progress',
    } satisfies TransferProgress);

    const writeStream = fs.createWriteStream(destPath);

    await new Promise<void>((resolve, reject) => {
      req.on('data', (chunk: Buffer) => {
        bytesTransferred += chunk.length;
        if (bytesTransferred > MAX_UPLOAD_BYTES) {
          req.destroy();
          writeStream.destroy();
          reject(new Error('Upload exceeded 4 GB size limit'));
          return;
        }
        if (bytesTransferred - lastEmitBytes >= 262144) {
          lastEmitBytes = bytesTransferred;
          this.emit('transfer_progress', {
            transferId,
            direction: 'phone_to_pc',
            fileName: path.basename(destPath),
            bytesTransferred,
            totalBytes: totalBytes || bytesTransferred,
            status: 'in_progress',
          } satisfies TransferProgress);
        }
      });

      req.on('aborted', () => {
        writeStream.destroy();
        reject(new Error('Upload aborted by client'));
      });

      req.on('error', (err) => {
        writeStream.destroy();
        reject(err);
      });

      writeStream.on('error', reject);
      writeStream.on('finish', resolve);
      req.pipe(writeStream);
    }).catch((err) => {
      try {
        if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      } catch {
        // ignore cleanup error
      }
      this.emit('transfer_progress', {
        transferId,
        direction: 'phone_to_pc',
        fileName: path.basename(destPath),
        bytesTransferred,
        totalBytes,
        status: 'failed',
        error: err instanceof Error ? err.message : 'Upload failed',
      } satisfies TransferProgress);
      throw err;
    });

    this.emit('transfer_progress', {
      transferId,
      direction: 'phone_to_pc',
      fileName: path.basename(destPath),
      bytesTransferred,
      totalBytes: totalBytes || bytesTransferred,
      status: 'completed',
      savedPath: destPath,
    } satisfies TransferProgress);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        transferId,
        fileName: path.basename(destPath),
        savedPath: destPath,
        bytesReceived: bytesTransferred,
      })
    );
  }

  private handleFileDownload(res: http.ServerResponse, transferId: string): void {
    const item = this.outgoingFiles.get(transferId);
    if (!item || !fs.existsSync(item.filePath)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'File not found' }));
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': item.fileSize,
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(item.fileName)}`,
    });

    let bytesTransferred = 0;
    let lastEmitBytes = 0;
    const readStream = fs.createReadStream(item.filePath);

    readStream.on('data', (chunk: Buffer | string) => {
      const len = typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
      bytesTransferred += len;
      if (bytesTransferred - lastEmitBytes >= 262144) {
        lastEmitBytes = bytesTransferred;
        this.emit('transfer_progress', {
          transferId,
          direction: 'pc_to_phone',
          fileName: item.fileName,
          bytesTransferred,
          totalBytes: item.fileSize,
          status: 'in_progress',
        } satisfies TransferProgress);
      }
    });

    readStream.on('end', () => {
      this.emit('transfer_progress', {
        transferId,
        direction: 'pc_to_phone',
        fileName: item.fileName,
        bytesTransferred: item.fileSize,
        totalBytes: item.fileSize,
        status: 'completed',
      } satisfies TransferProgress);
      this.outgoingFiles.delete(transferId);
    });

    readStream.on('error', (err) => {
      this.emit('transfer_progress', {
        transferId,
        direction: 'pc_to_phone',
        fileName: item.fileName,
        bytesTransferred,
        totalBytes: item.fileSize,
        status: 'failed',
        error: err.message,
      } satisfies TransferProgress);
      res.destroy(err);
    });

    readStream.pipe(res);
  }
}
