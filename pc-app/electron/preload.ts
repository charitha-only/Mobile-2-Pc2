import { contextBridge, ipcRenderer, webUtils } from 'electron';

export interface PairingInfo {
  name: string;
  ips: string[];
  port: number;
  pin: string;
  qrPayload: string;
  qrDataUrl?: string;
}

const api = {
  getInitialState: () => ipcRenderer.invoke('get-initial-state'),
  regeneratePin: () => ipcRenderer.invoke('regenerate-pin'),
  disconnectDevice: () => ipcRenderer.invoke('disconnect-device'),
  sendControl: (payload: Record<string, unknown>) => ipcRenderer.invoke('send-control', payload),
  pickFilesToSend: () => ipcRenderer.invoke('pick-files-to-send'),
  sendFilePaths: (paths: string[]) => ipcRenderer.invoke('send-file-paths', paths),
  chooseDownloadDir: () => ipcRenderer.invoke('choose-download-dir'),
  openDownloadDir: () => ipcRenderer.invoke('open-download-dir'),
  openPathInExplorer: (targetPath: string) => ipcRenderer.invoke('open-path', targetPath),
  writePcClipboard: (text: string) => ipcRenderer.invoke('write-pc-clipboard', text),
  readPcClipboard: () => ipcRenderer.invoke('read-pc-clipboard'),
  getPathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  onPairingUpdated: (cb: (info: PairingInfo) => void) => {
    const listener = (_: unknown, info: PairingInfo) => cb(info);
    ipcRenderer.on('pairing-updated', listener);
    return () => ipcRenderer.off('pairing-updated', listener);
  },
  onDeviceConnected: (cb: (device: unknown) => void) => {
    const listener = (_: unknown, device: unknown) => cb(device);
    ipcRenderer.on('device-connected', listener);
    return () => ipcRenderer.off('device-connected', listener);
  },
  onDeviceStatus: (cb: (device: unknown) => void) => {
    const listener = (_: unknown, device: unknown) => cb(device);
    ipcRenderer.on('device-status', listener);
    return () => ipcRenderer.off('device-status', listener);
  },
  onDeviceDisconnected: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('device-disconnected', listener);
    return () => ipcRenderer.off('device-disconnected', listener);
  },
  onVideoFrame: (cb: (frame: Uint8Array) => void) => {
    const listener = (_: unknown, frame: Uint8Array) => cb(frame);
    ipcRenderer.on('video-frame', listener);
    return () => ipcRenderer.off('video-frame', listener);
  },
  onTransferProgress: (cb: (progress: unknown) => void) => {
    const listener = (_: unknown, progress: unknown) => cb(progress);
    ipcRenderer.on('transfer-progress', listener);
    return () => ipcRenderer.off('transfer-progress', listener);
  },
  onPhoneClipboard: (cb: (text: string) => void) => {
    const listener = (_: unknown, text: string) => cb(text);
    ipcRenderer.on('phone-clipboard', listener);
    return () => ipcRenderer.off('phone-clipboard', listener);
  },
};

contextBridge.exposeInMainWorld('phone2pc', api);
