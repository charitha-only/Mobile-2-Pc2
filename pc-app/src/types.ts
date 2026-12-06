export interface PairingInfo {
  name: string;
  ips: string[];
  port: number;
  pin: string;
  certSha256?: string;
  qrPayload: string;
  qrDataUrl?: string;
}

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

export interface Phone2PcBridge {
  getInitialState: () => Promise<{
    pairing: PairingInfo | null;
    device: DeviceInfo | null;
    downloadDir: string;
  }>;
  regeneratePin: () => Promise<PairingInfo | null>;
  disconnectDevice: () => Promise<boolean>;
  sendControl: (payload: Record<string, unknown>) => Promise<boolean>;
  pickFilesToSend: () => Promise<TransferProgress[]>;
  sendFilePaths: (paths: string[]) => Promise<TransferProgress[]>;
  chooseDownloadDir: () => Promise<string>;
  openDownloadDir: () => Promise<void>;
  openPathInExplorer: (targetPath: string) => Promise<void>;
  writePcClipboard: (text: string) => Promise<boolean>;
  readPcClipboard: () => Promise<string>;
  getPathForFile: (file: File) => string;
  onPairingUpdated: (cb: (info: PairingInfo) => void) => () => void;
  onDeviceConnected: (cb: (device: DeviceInfo) => void) => () => void;
  onDeviceStatus: (cb: (device: DeviceInfo) => void) => () => void;
  onDeviceDisconnected: (cb: () => void) => () => void;
  onVideoFrame: (cb: (frame: Uint8Array) => void) => () => void;
  onTransferProgress: (cb: (progress: TransferProgress) => void) => () => void;
  onPhoneClipboard: (cb: (text: string) => void) => () => void;
}

declare global {
  interface Window {
    phone2pc: Phone2PcBridge;
  }
}
