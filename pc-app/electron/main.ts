import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import QRCode from 'qrcode';
import { Phone2PcServer } from './server';

let mainWindow: BrowserWindow | null = null;
let server: Phone2PcServer | null = null;

const isDev = !app.isPackaged && process.env.NODE_ENV !== 'production';

async function buildPairingPayload() {
  if (!server) return null;
  const info = server.getPairingInfo();
  const qrDataUrl = await QRCode.toDataURL(info.qrPayload, {
    width: 240,
    margin: 2,
    color: { dark: '#0f172a', light: '#ffffff' },
  });
  return { ...info, qrDataUrl };
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 960,
    minHeight: 680,
    backgroundColor: '#020617',
    title: 'Phone2PC',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!targetUrl.startsWith('file://') && !targetUrl.startsWith('http://localhost:5173')) {
      event.preventDefault();
    }
  });

  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else if (isDev && fs.existsSync(path.join(__dirname, '../dist/index.html'))) {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  } else if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

async function initServer() {
  const defaultDownloadDir = path.join(app.getPath('downloads'), 'Phone2PC');
  const certDir = path.join(app.getPath('userData'), 'certs');
  server = new Phone2PcServer({
    port: 45678,
    discoveryPort: 45679,
    downloadDir: defaultDownloadDir,
    certDir,
    onVideoFrame: (frame) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('video-frame', new Uint8Array(frame));
      }
    },
  });

  server.on('pairing_updated', async () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('pairing-updated', await buildPairingPayload());
    }
  });

  server.on('device_connected', (device) => {
    mainWindow?.webContents.send('device-connected', device);
  });

  server.on('device_status', (device) => {
    mainWindow?.webContents.send('device-status', device);
  });

  server.on('device_disconnected', () => {
    mainWindow?.webContents.send('device-disconnected');
  });

  server.on('transfer_progress', (progress) => {
    mainWindow?.webContents.send('transfer-progress', progress);
  });

  server.on('phone_clipboard', (text: string) => {
    clipboard.writeText(text);
    mainWindow?.webContents.send('phone-clipboard', text);
  });

  await server.start();
}

function registerIpcHandlers() {
  ipcMain.handle('get-initial-state', async () => {
    return {
      pairing: await buildPairingPayload(),
      device: server?.getConnectedDevice() ?? null,
      downloadDir: server?.getDownloadDir() ?? '',
    };
  });

  ipcMain.handle('regenerate-pin', async () => {
    server?.regeneratePin();
    return buildPairingPayload();
  });

  ipcMain.handle('disconnect-device', () => {
    server?.disconnectDevice();
    return true;
  });

  ipcMain.handle('send-control', (_event, payload: Record<string, unknown>) => {
    return server?.sendControl(payload) ?? false;
  });

  ipcMain.handle('pick-files-to-send', async () => {
    if (!mainWindow || !server) return [];
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select files to send to Phone',
      properties: ['openFile', 'multiSelections'],
    });
    if (result.canceled) return [];
    return result.filePaths
      .map((p) => server!.sendFileToPhone(p))
      .filter((x) => x !== null);
  });

  ipcMain.handle('send-file-paths', (_event, filePaths: string[]) => {
    if (!server) return [];
    return filePaths
      .map((p) => server!.sendFileToPhone(p))
      .filter((x) => x !== null);
  });

  ipcMain.handle('choose-download-dir', async () => {
    if (!mainWindow || !server) return '';
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose folder for received phone files',
      defaultPath: server.getDownloadDir(),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return server.getDownloadDir();
    }
    server.setDownloadDir(result.filePaths[0]);
    return server.getDownloadDir();
  });

  ipcMain.handle('open-download-dir', async () => {
    if (!server) return;
    const dir = server.getDownloadDir();
    fs.mkdirSync(dir, { recursive: true });
    await shell.openPath(dir);
  });

  ipcMain.handle('open-path', async (_event, targetPath: string) => {
    if (!server || !targetPath) return;
    const baseDir = path.resolve(server.getDownloadDir());
    const resolved = path.resolve(targetPath);
    if ((resolved === baseDir || resolved.startsWith(baseDir + path.sep)) && fs.existsSync(resolved)) {
      shell.showItemInFolder(resolved);
    }
  });

  ipcMain.handle('write-pc-clipboard', (_event, text: string) => {
    clipboard.writeText(text);
    return true;
  });

  ipcMain.handle('read-pc-clipboard', () => {
    return clipboard.readText();
  });
}

app.whenReady().then(async () => {
  registerIpcHandlers();
  try {
    await initServer();
  } catch (err) {
    dialog.showErrorBox(
      'Phone2PC Server Error',
      `Could not start LAN server on port 45678.\n\n${err instanceof Error ? err.message : String(err)}`
    );
    app.quit();
    return;
  }
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', async () => {
  if (server) {
    await server.stop();
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
