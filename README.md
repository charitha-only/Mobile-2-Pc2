# Phone2PC — Wireless Phone Mirroring, Remote Control & File Transfer (A to Z)

Phone2PC connects your **Android phone** and **Windows PC** directly over **Wi-Fi (LAN)** — no USB cable or ADB required.

## What's Included

1. **PC Desktop App (`pc-app/`)** — Electron + React + TypeScript + Node.js LAN Server
   - Live QR Code + 6-digit PIN pairing & UDP LAN discovery responder (`45679`)
   - Low-latency H.264 WebCodecs (`VideoDecoder`) screen mirror + JPEG fallback mode
   - Remote mouse & touch control (click = tap, hold = long press, drag = swipe, wheel = scroll)
   - PC keyboard typing directly into Android inputs + `Ctrl+V` paste
   - Navigation dock: Back, Home, Recents, Notifications, Volume, Screenshot, Lock Screen
   - Drag & Drop two-way File Transfer (`PC ↔ Phone`) over local HTTP streaming (`45678`)
   - Bidirectional Clipboard sync

2. **Android Mobile App (`mobile-app/`)** — Native Android (Kotlin, Min SDK 26 / Android 8.0+)
   - QR Code Scanner + automatic Wi-Fi PC discovery (`Find PC`) + manual IP/PIN connect
   - Foreground `MediaProjection` screen capture with hardware H.264 `MediaCodec` + JPEG fallback
   - `RemoteControlAccessibilityService` for system-wide remote taps, swipes, scrolling, global nav actions, volume, and text input
   - Two-way File Transfer (upload via picker or Android Share Sheet `ACTION_SEND`; incoming PC files saved to `Downloads/Phone2PC`)
   - Battery, resolution, and permission status telemetry

---

## Project Structure

```text
phone 2 pc/
├── pc-app/                         # Electron + React + Node.js Desktop App
│   ├── electron/
│   │   ├── main.ts                 # Electron window, tray/IPC, QR generation
│   │   ├── preload.ts              # Context-isolated bridge + File path helper
│   │   └── server.ts               # HTTP + WebSocket + UDP Discovery LAN server
│   ├── src/
│   │   ├── App.tsx                 # Main desktop UI (Pairing, Controls, Files, Clipboard)
│   │   ├── video/ScreenCanvas.tsx  # H.264 WebCodecs + JPEG canvas & gesture capture
│   │   └── index.css               # Dark studio UI styling
│   └── tests/server.test.mjs       # Automated server protocol & file transfer tests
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

## Step-by-Step Setup & Running

### 1. Run or Package the PC App

**Option A — Pre-built Windows `.exe` (No Node.js required on target PC):**
- **Portable standalone `.exe` (double-click to run):** `pc-app\release\Phone2PC-1.0.0-Portable.exe`
- **Windows Installer `.exe` (creates Desktop & Start Menu shortcuts):** `pc-app\release\Phone2PC Setup 1.0.0.exe`

To rebuild the Windows `.exe` installers anytime:
```powershell
cd "d:\Github Project\phone 2 pc\pc-app"
npm run pack:win
```

**Option B — Run from source:**
```powershell
cd "d:\Github Project\phone 2 pc\pc-app"
npm install
npm start
```

> **Windows Firewall Notice:** The first time Electron runs, Windows Defender Firewall may ask to allow network access. Allow **Private networks** (your home/office Wi-Fi) so your phone can reach ports `45678` (TCP) and `45679` (UDP).

### 2. Build / Install the Android App

The debug APK is built at:
`mobile-app\app\build\outputs\apk\debug\app-debug.apk`

To rebuild it anytime from PowerShell:

```powershell
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\sdk"
cd "d:\Github Project\phone 2 pc\mobile-app"
.\gradlew.bat testDebugUnitTest assembleDebug
```

To install onto a connected Android phone via ADB (or copy `app-debug.apk` to your phone and install it):

```powershell
& "$env:LOCALAPPDATA\Android\sdk\platform-tools\adb.exe" install -r "d:\Github Project\phone 2 pc\mobile-app\app\build\outputs\apk\debug\app-debug.apk"
```

### 3. Connect & Use (A to Z)

1. Connect both your **PC** and **Android phone** to the **same Wi-Fi network**.
2. Launch **Phone2PC** on your PC — a QR code, LAN IP, port (`45678`), and 6-digit PIN appear.
3. Open **Phone2PC** on your phone:
   - Tap **Scan QR** and point the camera at the PC screen (or tap **Find PC** and enter the 6-digit PIN).
   - Tap **Connect to PC**.
4. Tap **Start Screen Share** on your phone and approve Android's screen recording prompt — your phone screen appears live on your PC.
5. Tap **Enable** next to *Remote Touch Control* -> **Installed Apps / Downloaded Services** -> turn on **Phone2PC Remote Control** so mouse clicks, drags, keyboard typing, and navigation buttons on your PC control the phone.
   - *Note for Android 13+ sideloaded APKs:* If Android greys out the Accessibility toggle with "Restricted setting", open **Settings -> Apps -> Phone2PC -> ⋮ (top right) -> Allow restricted settings**, then re-enable the Accessibility service.
6. **File Transfer:**
   - **PC → Phone:** Drag and drop any file(s) onto the PC app window (or click the dropzone). Saved on phone under `Downloads/Phone2PC`.
   - **Phone → PC:** Tap **Send Files** in the mobile app (or use Android's **Share → Phone2PC** from Gallery/Files). Saved on PC under `%USERPROFILE%\Downloads\Phone2PC` (changeable in the sidebar).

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
