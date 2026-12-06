# Phone2PC Privacy & Security Policy

**Effective Date:** December 6, 2026

## Zero Data Collection Guarantee

Phone2PC (**PC Desktop App** & **Android Mobile App**) is a **100% offline-first, local-network (LAN) tool**:

- **No Personal Data Collected:** We do **not** collect, store, sell, or transmit your name, contacts, photos, files, screen content, keystrokes, clipboard text, device identifiers, or usage analytics.
- **No External Servers or Cloud Relay:** All communication happens **directly between your Android phone and your Windows PC over your own local Wi-Fi network**. Nothing is ever sent to the developer or any third-party server.
- **No Ads, Trackers, or Telemetry SDKs:** Both applications contain zero advertising, analytics, or crash-reporting trackers.

---

## Security Architecture

- **End-to-End LAN Encryption:** All screen video streams, remote touch/keyboard commands, clipboard sync, and file transfers run over **TLS (`wss://` and `https://`)** with a local 2048-bit RSA certificate and **SHA-256 certificate fingerprint pinning**.
- **6-Digit PIN & Brute-Force Protection:** Every pairing session requires a 6-digit PIN that automatically rotates every 5 minutes while unpaired and locks out for 15 seconds after 5 failed attempts.
- **Header-Only Session Tokens:** HTTP file transfer endpoints require a random 192-bit `Authorization: Bearer` token bound to the active session.
- **User-Controlled Security Switches:**
  - **Pause Remote Control:** Immediately block all remote touch/keyboard inputs from the PC without disabling Android settings.
  - **Auto-Stop on Screen Off:** Automatically stops screen sharing whenever your phone screen turns off/locks.
  - **Disconnect & Rotate PIN:** Immediately terminates the active session and invalidates the previous PIN and session token.

---

## Android Permissions & Exact Purpose

Every permission requested by **Phone2PC** is used strictly for the feature you activate — **never for any unauthorized background activity**:

1. **Camera (`CAMERA`)** — Requested only when you tap **Scan QR** to read the pairing QR code displayed on your PC. Camera frames are never saved or transmitted.
2. **Screen Capture (`MediaProjection`)** — Requested by Android only when you tap **Start Screen Share**. Frames are streamed solely to your paired PC over encrypted LAN and stop immediately when you tap **Stop** or lock your screen (when Auto-Stop is enabled).
3. **Accessibility Service (`BIND_ACCESSIBILITY_SERVICE`)** — Optional, user-enabled only. Used solely to execute touch gestures, navigation buttons (Back/Home/Recents), and text typing initiated by you on your paired PC. Screen content and keystrokes are never logged or sent outside your LAN.
4. **Notifications & Foreground Service (`POST_NOTIFICATIONS`, `FOREGROUND_SERVICE`)** — Keeps your active local Wi-Fi session reliable and provides a persistent notification with a one-tap **Disconnect** button.
5. **Local Network (`INTERNET`, `ACCESS_WIFI_STATE`, `ACCESS_NETWORK_STATE`)** — Used exclusively for local Wi-Fi PC discovery (UDP) and encrypted LAN communication (`wss://` / `https://`) with your paired PC.
