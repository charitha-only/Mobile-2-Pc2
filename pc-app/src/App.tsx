import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  Battery,
  Bell,
  Camera,
  Clipboard,
  Eye,
  FolderOpen,
  Home,
  Layers,
  Lock,
  MonitorSmartphone,
  MousePointerClick,
  Play,
  RefreshCw,
  Send,
  Settings2,
  ShieldCheck,
  Smartphone,
  Square,
  UploadCloud,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { DeviceInfo, PairingInfo, TransferProgress } from './types';
import { ScreenCanvas } from './video/ScreenCanvas';

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function App() {
  const [pairing, setPairing] = useState<PairingInfo | null>(null);
  const [device, setDevice] = useState<DeviceInfo | null>(null);
  const [downloadDir, setDownloadDir] = useState('');
  const [transfers, setTransfers] = useState<TransferProgress[]>([]);
  const [fps, setFps] = useState(0);
  const [streamModeLabel, setStreamModeLabel] = useState('idle');
  const [preferredMode, setPreferredMode] = useState<'h264' | 'jpeg'>('h264');
  const [preferredSize, setPreferredSize] = useState(1080);
  const [textDraft, setTextDraft] = useState('');
  const [phoneClipboard, setPhoneClipboard] = useState('');
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [viewOnly, setViewOnly] = useState(false);
  const [showSecurityModal, setShowSecurityModal] = useState(false);
  const [clipboardNotice, setClipboardNotice] = useState('');

  useEffect(() => {
    window.phone2pc.getInitialState().then((state) => {
      setPairing(state.pairing);
      setDevice(state.device);
      setDownloadDir(state.downloadDir);
    });

    const unsubs = [
      window.phone2pc.onPairingUpdated(setPairing),
      window.phone2pc.onDeviceConnected((dev) => {
        setDevice(dev);
        setPreferredMode(dev.streamMode || 'h264');
      }),
      window.phone2pc.onDeviceStatus((dev) => {
        setDevice(dev);
        if (dev.streamMode) setPreferredMode(dev.streamMode);
      }),
      window.phone2pc.onDeviceDisconnected(() => {
        setDevice(null);
        setFps(0);
        setStreamModeLabel('idle');
      }),
      window.phone2pc.onPhoneClipboard((text) => setPhoneClipboard(text)),
      window.phone2pc.onTransferProgress((item) => {
        setTransfers((prev) => {
          const idx = prev.findIndex((t) => t.transferId === item.transferId);
          if (idx === -1) return [item, ...prev].slice(0, 30);
          const next = [...prev];
          next[idx] = { ...next[idx], ...item };
          return next;
        });
      }),
    ];

    return () => unsubs.forEach((fn) => fn());
  }, []);

  const sendControl = useCallback((payload: Record<string, unknown>) => {
    window.phone2pc.sendControl(payload);
  }, []);

  const handleStats = useCallback((newFps: number, mode: string) => {
    setFps(newFps);
    setStreamModeLabel(mode);
  }, []);

  const handleRequestKeyframe = useCallback(() => {
    sendControl({ type: 'stream_control', action: 'request_keyframe' });
  }, [sendControl]);

  const handleSendText = (e: React.FormEvent) => {
    e.preventDefault();
    if (!textDraft.trim()) return;
    sendControl({ type: 'text_input', action: 'type', text: textDraft });
    setTextDraft('');
  };

  const handlePushPcClipboard = async () => {
    const text = await window.phone2pc.readPcClipboard();
    if (text) {
      sendControl({ type: 'clipboard_set', text });
      setClipboardNotice('Pushed PC clipboard to phone');
    } else {
      setClipboardNotice('PC clipboard is empty');
    }
    setTimeout(() => setClipboardNotice(''), 2500);
  };

  const handleApplyStreamSettings = (mode: 'h264' | 'jpeg', maxSize: number) => {
    setPreferredMode(mode);
    setPreferredSize(maxSize);
    sendControl({
      type: 'stream_control',
      action: 'set_quality',
      mode,
      maxSize,
      bitrate: maxSize >= 1080 ? 4500000 : 2500000,
      fps: 30,
    });
  };

  const handleWindowDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer.types.includes('Files')) {
      setIsDraggingFiles(true);
    }
  };

  const handleWindowDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget === e.target) {
      setIsDraggingFiles(false);
    }
  };

  const handleWindowDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingFiles(false);
    if (!device) return;
    const files = Array.from(e.dataTransfer.files);
    const paths = files.map((f) => window.phone2pc.getPathForFile(f)).filter(Boolean);
    if (paths.length > 0) {
      await window.phone2pc.sendFilePaths(paths);
    }
  };

  return (
    <div
      className="app-shell"
      onDragOver={handleWindowDragOver}
      onDragLeave={handleWindowDragLeave}
      onDrop={handleWindowDrop}
    >
      {isDraggingFiles && (
        <div className="drag-overlay">
          <UploadCloud size={48} color="#818cf8" />
          <h2>{device ? 'Drop files to send to Phone' : 'Connect your phone first to send files'}</h2>
        </div>
      )}

      {showSecurityModal && (
        <div className="modal-backdrop" onClick={() => setShowSecurityModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h3>
              <ShieldCheck size={20} color="#22c55e" />
              Privacy &amp; Local Security Guarantee
            </h3>
            <p className="muted-note" style={{ fontSize: 13 }}>
              Phone2PC operates <strong>100% on your local Wi-Fi network</strong>. Zero data, files, screen frames, or keystrokes are ever collected or sent to external servers.
            </p>
            <ul>
              <li><strong>End-to-End LAN TLS (`wss://` &amp; `https://`):</strong> Encrypted with a 2048-bit RSA certificate and SHA-256 fingerprint pinning.</li>
              <li><strong>Pairing PIN &amp; Brute-Force Lockout:</strong> PIN auto-rotates every 5 minutes while unpaired and locks out after 5 wrong attempts.</li>
              <li><strong>Header-Only Session Tokens:</strong> File transfers authenticate using Bearer tokens and enforce strict download path isolation.</li>
              <li><strong>User-Controlled Permissions:</strong> Screen share and remote touch/keyboard can be paused instantly from either your phone or PC.</li>
            </ul>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button className="btn primary" onClick={() => setShowSecurityModal(false)}>
                Got it
              </button>
            </div>
          </div>
        </div>
      )}

      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">
            <MonitorSmartphone size={18} />
          </div>
          <span>Phone2PC</span>
        </div>

        <div className="status-pills">
          <button className="pill ok" style={{ cursor: 'pointer' }} onClick={() => setShowSecurityModal(true)}>
            <ShieldCheck size={14} />
            Local TLS · Zero Data Collected
          </button>
          {device ? (
            <>
              <span className="pill ok">
                <Wifi size={14} />
                {device.deviceName} ({device.model})
              </span>
              {device.batteryLevel >= 0 && (
                <span className="pill">
                  <Battery size={14} />
                  {device.batteryLevel}%{device.isCharging ? ' ⚡' : ''}
                </span>
              )}
              <span className="pill">
                {fps} FPS · {streamModeLabel}
              </span>
              {!device.accessibilityEnabled && (
                <span className="pill warn">
                  Touch Control Off — Enable Accessibility on Phone
                </span>
              )}
              {device.accessibilityEnabled && device.remoteControlAllowed === false && (
                <span className="pill warn">
                  Remote Control Paused on Phone
                </span>
              )}
              <button className="btn danger" onClick={() => window.phone2pc.disconnectDevice()}>
                Disconnect
              </button>
            </>
          ) : (
            <span className="pill">
              <WifiOff size={14} />
              Waiting for Android device on Wi-Fi…
            </span>
          )}
        </div>
      </header>

      <div className="main-grid">
        <main className="stage-pane">
          {!device ? (
            <section className="pairing-card">
              <div className="qr-box">
                {pairing?.qrDataUrl ? (
                  <img src={pairing.qrDataUrl} alt="Pair Phone2PC QR Code" />
                ) : (
                  <span>Generating QR…</span>
                )}
              </div>

              <div className="pairing-info">
                <h2>Pair your Android Phone</h2>
                <p>
                  Connect both your phone and PC to the same Wi-Fi network, then open the{' '}
                  <strong>Phone2PC</strong> mobile app and scan this QR code or select this PC.
                </p>

                <div className="meta-grid">
                  <div className="meta-box">
                    <div className="meta-label">PC IP Address</div>
                    <div className="meta-value">{pairing?.ips?.[0] || 'No LAN IP'}</div>
                  </div>
                  <div className="meta-box">
                    <div className="meta-label">Port</div>
                    <div className="meta-value">{pairing?.port ?? 45678}</div>
                  </div>
                  <div className="meta-box" style={{ gridColumn: '1 / -1' }}>
                    <div className="meta-label">Pairing PIN (TLS Encrypted · {pairing?.certSha256 ? pairing.certSha256.slice(0, 12).toUpperCase() : 'INIT'})</div>
                    <div className="pin-row">
                      <span className="meta-value pin-digits">{pairing?.pin || '------'}</span>
                      <button className="btn" onClick={() => window.phone2pc.regeneratePin()}>
                        <RefreshCw size={14} /> New PIN
                      </button>
                    </div>
                  </div>
                </div>

                <ol className="steps-list">
                  <li>Install and open <strong>Phone2PC</strong> on your Android phone.</li>
                  <li>Scan the QR code or tap this PC under discovered devices and enter the PIN.</li>
                  <li>Enable <strong>Screen Share</strong> and <strong>Accessibility Control</strong> when prompted.</li>
                </ol>
              </div>
            </section>
          ) : (
            <div className="mirror-workspace">
              <ScreenCanvas
                deviceWidth={device.screenWidth}
                deviceHeight={device.screenHeight}
                projectionActive={device.projectionActive}
                viewOnly={viewOnly || device.remoteControlAllowed === false}
                onTouch={sendControl}
                onTextInput={sendControl}
                onRequestKeyframe={handleRequestKeyframe}
                onStats={handleStats}
              />

              <aside className="control-dock" title="Remote Navigation & Device Controls">
                <button
                  className={`btn icon-only ${viewOnly ? 'primary' : ''}`}
                  title={viewOnly ? 'View-Only Mode Active (Click to allow PC touch)' : 'Toggle View-Only Lock'}
                  onClick={() => setViewOnly((v) => !v)}
                >
                  {viewOnly ? <Eye size={16} /> : <MousePointerClick size={16} />}
                </button>

                <div className="dock-divider" />
                {(() => {
                  const controlsDisabled = viewOnly || !device.accessibilityEnabled || device.remoteControlAllowed === false;
                  const disabledHint = viewOnly
                    ? 'View-Only Lock is active'
                    : device.remoteControlAllowed === false
                      ? 'Remote Control paused on Phone'
                      : !device.accessibilityEnabled
                        ? 'Enable Accessibility on Phone'
                        : '';
                  return (
                    <>
                      <button
                        className="btn icon-only"
                        disabled={controlsDisabled}
                        title={disabledHint || 'Back'}
                        onClick={() => sendControl({ type: 'nav', action: 'back' })}
                      >
                        <ArrowLeft size={16} />
                      </button>
                      <button
                        className="btn icon-only"
                        disabled={controlsDisabled}
                        title={disabledHint || 'Home'}
                        onClick={() => sendControl({ type: 'nav', action: 'home' })}
                      >
                        <Home size={16} />
                      </button>
                      <button
                        className="btn icon-only"
                        disabled={controlsDisabled}
                        title={disabledHint || 'Recent Apps'}
                        onClick={() => sendControl({ type: 'nav', action: 'recents' })}
                      >
                        <Layers size={16} />
                      </button>
                      <button
                        className="btn icon-only"
                        disabled={controlsDisabled}
                        title={disabledHint || 'Open Notification Shade'}
                        onClick={() => sendControl({ type: 'nav', action: 'notifications' })}
                      >
                        <Bell size={16} />
                      </button>

                      <div className="dock-divider" />

                      <button
                        className="btn icon-only"
                        disabled={controlsDisabled}
                        title={disabledHint || 'Volume Up'}
                        onClick={() => sendControl({ type: 'nav', action: 'volume_up' })}
                      >
                        <Volume2 size={16} />
                      </button>
                      <button
                        className="btn icon-only"
                        disabled={controlsDisabled}
                        title={disabledHint || 'Volume Down'}
                        onClick={() => sendControl({ type: 'nav', action: 'volume_down' })}
                      >
                        <VolumeX size={16} />
                      </button>
                      <button
                        className="btn icon-only"
                        disabled={controlsDisabled}
                        title={disabledHint || 'Take Screenshot on Phone'}
                        onClick={() => sendControl({ type: 'nav', action: 'screenshot' })}
                      >
                        <Camera size={16} />
                      </button>
                      <button
                        className="btn icon-only"
                        disabled={controlsDisabled}
                        title={disabledHint || 'Lock Phone Screen'}
                        onClick={() => sendControl({ type: 'nav', action: 'lock' })}
                      >
                        <Lock size={16} />
                      </button>
                    </>
                  );
                })()}

                <div className="dock-divider" />

                {device.projectionActive ? (
                  <button
                    className="btn icon-only danger"
                    title="Stop Screen Stream"
                    onClick={() => sendControl({ type: 'stream_control', action: 'stop' })}
                  >
                    <Square size={15} />
                  </button>
                ) : (
                  <button
                    className="btn icon-only primary"
                    title="Request Screen Stream Start"
                    onClick={() =>
                      sendControl({
                        type: 'stream_control',
                        action: 'start',
                        mode: preferredMode,
                        maxSize: preferredSize,
                      })
                    }
                  >
                    <Play size={15} />
                  </button>
                )}
              </aside>
            </div>
          )}
        </main>

        <aside className="sidebar">
          <div className="card">
            <div className="card-header">
              <div className="card-title">
                <UploadCloud size={16} color="#818cf8" />
                File Transfer (PC ↔ Phone)
              </div>
              <button className="btn" onClick={() => window.phone2pc.openDownloadDir()}>
                <FolderOpen size={14} /> Open
              </button>
            </div>

            <div
              className="dropzone"
              onClick={() => device && window.phone2pc.pickFilesToSend()}
            >
              <Smartphone size={22} color="#818cf8" />
              <p>
                {device
                  ? 'Drag & drop files anywhere or click here to send to Phone'
                  : 'Connect phone to send & receive files'}
              </p>
            </div>

            <div className="card-header">
              <p className="muted-note">Saved to: {downloadDir}</p>
              <button className="btn" onClick={async () => setDownloadDir(await window.phone2pc.chooseDownloadDir())}>
                Change
              </button>
            </div>

            {transfers.length > 0 && (
              <div className="transfer-list">
                {transfers.map((t) => {
                  const pct = t.totalBytes > 0 ? Math.min(100, Math.round((t.bytesTransferred / t.totalBytes) * 100)) : 0;
                  return (
                    <div key={t.transferId} className="transfer-item">
                      <div className="transfer-row">
                        <span className="transfer-name">
                          {t.direction === 'pc_to_phone' ? (
                            <ArrowUpRight size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                          ) : (
                            <ArrowDownLeft size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                          )}
                          {t.fileName}
                        </span>
                        <span>{t.status === 'completed' ? 'Done' : t.status === 'failed' ? 'Failed' : `${pct}%`}</span>
                      </div>
                      <div className="progress-track">
                        <div className="progress-fill" style={{ width: `${t.status === 'completed' ? 100 : pct}%` }} />
                      </div>
                      <div className="transfer-row">
                        <span className="muted-note">
                          {formatBytes(t.bytesTransferred)} / {formatBytes(t.totalBytes)}
                        </span>
                        {t.savedPath && (
                          <button
                            className="btn"
                            style={{ padding: '2px 7px', fontSize: 11 }}
                            onClick={() => window.phone2pc.openPathInExplorer(t.savedPath!)}
                          >
                            Show
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="card">
            <div className="card-header">
              <div className="card-title">
                <Clipboard size={16} color="#22d3ee" />
                Keyboard & Clipboard Sync
              </div>
              <button
                className="btn"
                disabled={!device || viewOnly || device.remoteControlAllowed === false}
                onClick={handlePushPcClipboard}
              >
                Push Clipboard
              </button>
            </div>

            <form className="input-row" onSubmit={handleSendText}>
              <input
                className="text-input"
                placeholder={
                  !device
                    ? 'Connect phone first…'
                    : viewOnly || device.remoteControlAllowed === false
                      ? 'Remote control is paused…'
                      : 'Type text directly onto phone…'
                }
                value={textDraft}
                disabled={!device || viewOnly || device.remoteControlAllowed === false}
                onChange={(e) => setTextDraft(e.target.value)}
              />
              <button
                className="btn primary"
                type="submit"
                disabled={!device || viewOnly || device.remoteControlAllowed === false || !textDraft.trim()}
              >
                <Send size={14} />
              </button>
            </form>

            {clipboardNotice && <p className="muted-note" style={{ color: '#86efac' }}>{clipboardNotice}</p>}
            {phoneClipboard && (
              <p className="muted-note">
                Last from Phone (copied to PC): <strong>{phoneClipboard.slice(0, 120)}</strong>
              </p>
            )}
          </div>

          <div className="card">
            <div className="card-header">
              <div className="card-title">
                <Settings2 size={16} color="#94a3b8" />
                Stream Quality
              </div>
            </div>
            <div className="input-row">
              <select
                className="select-input"
                value={preferredMode}
                disabled={!device}
                onChange={(e) => handleApplyStreamSettings(e.target.value as 'h264' | 'jpeg', preferredSize)}
              >
                <option value="h264">H.264 Hardware (Low Latency)</option>
                <option value="jpeg">JPEG Stream (Max Compatibility)</option>
              </select>
              <select
                className="select-input"
                value={preferredSize}
                disabled={!device}
                onChange={(e) => handleApplyStreamSettings(preferredMode, Number(e.target.value))}
              >
                <option value={720}>720p Fast</option>
                <option value={1080}>1080p Sharp</option>
              </select>
            </div>
            <p className="muted-note">
              Tip: Click the phone screen and type directly with your PC keyboard, scroll with mouse wheel, or press Ctrl+V to paste!
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
export default App;
