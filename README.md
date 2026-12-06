# Phone2PC — Wireless Phone Mirroring, Remote Control & File Transfer (A to Z)

Phone2PC connects your **Android phone** and **Windows PC** securely over **Wi-Fi (LAN)** using **TLS-encrypted WebSockets (`wss://`) and HTTPS (`https://`)** with SHA-256 certificate pinning and 6-digit PIN pairing — no USB cable or ADB required.

> **Privacy Guarantee:** 100% local Wi-Fi only · Zero data collection · Zero cloud servers or tracking. See [PRIVACY_POLICY.md](PRIVACY_POLICY.md).

## Direct Downloads (GitHub Releases)

Download the pre-built installers separately from the **[Latest Release (v1.0.0)](https://github.com/charitha-only/Mobile-2-Pc2/releases/tag/v1.0.0)**:

- **Windows PC Installer:** [Phone2PC-Setup-1.0.0.exe](https://github.com/charitha-only/Mobile-2-Pc2/releases/download/v1.0.0/Phone2PC-Setup-1.0.0.exe)
- **Windows PC Portable (no install):** [Phone2PC-1.0.0-Portable.exe](https://github.com/charitha-only/Mobile-2-Pc2/releases/download/v1.0.0/Phone2PC-1.0.0-Portable.exe)
- **Android Mobile App (Signed Release APK):** [Phone2PC-v1.0.0-release.apk](https://github.com/charitha-only/Mobile-2-Pc2/releases/download/v1.0.0/Phone2PC-v1.0.0-release.apk)

---

## Security & Features

1. **PC Desktop App (`pc-app/`)** — Electron + React + TypeScript + Node.js TLS Server
   - Auto-generated 2048-bit RSA TLS certificate (`wss://` & `https://`) + SHA-256 fingerprint pinning
   - Live QR Code + 6-digit PIN pairing (with brute-force lockout) & UDP LAN discovery responder (`45679`)
   - Low-latency H.264 WebCodecs (`VideoDecoder`) screen mirror + JPEG fallback mode & dynamic portrait/landscape rotation support
   - Remote mouse & touch control (click = tap, hold = long press, drag = swipe, wheel = scroll)
   - PC keyboard typing directly into Android inputs + `Ctrl+V` paste
   - Navigation dock: Back, Home, Recents, Notifications, Volume, Screenshot, Lock Screen
   - Drag & Drop two-way File Transfer (`PC ↔ Phone`) over HTTPS streaming (`45678`)
   - Bidirectional Clipboard sync

2. **Android Mobile App (`mobile-app/`)** — Native Android (Kotlin, Min SDK 26 / Android 8.0+)
   - Hardened Release build: R8 minification & resource shrinking, `allowBackup="false"`, `usesCleartextTraffic="false"`, TLS certificate fingerprint pinning
   - QR Code Scanner + automatic Wi-Fi PC discovery (`Find PC`) + multi-IP failover + manual IP/PIN connect
   - Foreground `MediaProjection` screen capture with hardware H.264 `MediaCodec` + JPEG fallback + automatic rotation handling
   - `RemoteControlAccessibilityService` with explicit in-app disclosure dialog for remote taps, swipes, scrolling, global nav actions, volume, and text input
   - Two-way File Transfer (`Send Files`, Android Share Sheet `ACTION_SEND` / `ACTION_SEND_MULTIPLE`, incoming files saved to `Downloads/Phone2PC`)

---

## Project Structure

```text
phone 2 pc/
├── pc-app/                         # Electron + React + Node.js Desktop App
│   ├── electron/
│   │   ├── main.ts                 # Electron window, IPC, TLS certs, QR generation
│   │   ├── preload.ts              # Context-isolated bridge + File path helper
│   │   └── server.ts               # HTTPS + WSS + UDP Discovery LAN server
│   ├── src/
│   │   ├── App.tsx                 # Main desktop UI (Pairing, Controls, Files, Clipboard)
│   │   ├── video/ScreenCanvas.tsx  # H.264 WebCodecs + JPEG canvas & gesture capture
│   │   └── index.css               # Dark studio UI styling
│   └── tests/server.test.mjs       # Automated TLS server & file transfer tests
└── mobile-app/                     # Native Android Kotlin App
    └── app/src/main/java/com/phone2pc/mobile/
        ├── MainActivity.kt
        ├── protocol/ProtocolModels.kt
        ├── network/LanDiscovery.kt
        ├── capture/ScreenCapturer.kt
        ├── accessibility/RemoteControlAccessibilityService.kt
        └── service/Phone2PcService.kt
```

---

## Building from Source

### 1. PC App & Windows `.exe`

```powershell
cd "d:\Github Project\phone 2 pc\pc-app"
npm install
npm start
```

To build the Windows installers (`Phone2PC Setup 1.0.0.exe` and `Phone2PC-1.0.0-Portable.exe` in `pc-app\release\`):
```powershell
cd "d:\Github Project\phone 2 pc\pc-app"
npm run pack:win
```

> **Windows Firewall Notice:** Allow **Private networks** when prompted so your phone can reach ports `45678` (TCP/TLS) and `45679` (UDP).

### 2. Android Signed Release APK

Create `mobile-app/keystore.properties` pointing to your `.jks` keystore (not committed to git), then run:

```powershell
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\sdk"
cd "d:\Github Project\phone 2 pc\mobile-app"
.\gradlew.bat testDebugUnitTest assembleRelease
```

Output signed APK: `mobile-app\app\build\outputs\apk\release\app-release.apk`

---

## Connect & Use (A to Z)

1. Connect both your **PC** and **Android phone** to the **same Wi-Fi network**.
2. Launch **Phone2PC** on your PC — a QR code, LAN IP, port (`45678`), and 6-digit PIN appear.
3. Open **Phone2PC** on your phone:
   - If you previously installed an older debug APK, uninstall it first before installing the signed release APK.
   - Because the APK is distributed via GitHub Releases (outside Google Play Store), Google Play Protect may prompt **"Unrecognized app / Scan app"** on first sideload — tap **Scan app** (or **More details → Install anyway**).
   - Tap **Scan QR** and point the camera at the PC screen (or tap **Find PC** and enter the 6-digit PIN).
4. Tap **Start Screen Share** on your phone and approve Android's screen recording prompt.
5. Tap **Enable** next to *Remote Touch Control* -> read the disclosure -> **Open Settings** -> turn on **Phone2PC Remote Control**.
   - *Android 13+ sideloaded APKs:* If Android greys out the Accessibility toggle with "Restricted setting", open **Settings → Apps → Phone2PC → ⋮ (top right) → Allow restricted settings**, then re-enable the Accessibility service.

---

## Running Automated Tests

- **PC Server Tests:**
  ```powershell
  cd "d:\Github Project\phone 2 pc\pc-app"
  npm test
  ```
- **Android Unit Tests:**
  ```powershell
  $env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
  $env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\sdk"
  cd "d:\Github Project\phone 2 pc\mobile-app"
  .\gradlew.bat testDebugUnitTest
  ```
