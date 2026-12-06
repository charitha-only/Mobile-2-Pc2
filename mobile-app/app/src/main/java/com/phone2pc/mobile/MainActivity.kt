package com.phone2pc.mobile

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.provider.Settings
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import androidx.core.widget.doAfterTextChanged
import com.google.android.material.button.MaterialButton
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import com.phone2pc.mobile.accessibility.RemoteControlAccessibilityService
import com.phone2pc.mobile.databinding.ActivityMainBinding
import com.phone2pc.mobile.network.LanDiscovery
import com.phone2pc.mobile.protocol.ProtocolCodec
import com.phone2pc.mobile.protocol.ProtocolConstants
import com.phone2pc.mobile.service.Phone2PcService
import com.phone2pc.mobile.service.ServiceUiState
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var binding: ActivityMainBinding
    private var service: Phone2PcService? = null
    private var isBound = false
    private val bgExecutor = Executors.newSingleThreadExecutor()
    private val pendingSharedUris = mutableListOf<Uri>()

    private var pendingIps: List<String>? = null
    private var pendingPort: Int = ProtocolConstants.DEFAULT_PORT
    private var pendingPin: String = ""
    private var pendingCertSha256: String = ""
    private var selectedCertSha256: String = ""
    private var updatingInputsProgrammatically = false

    private val prefs by lazy { getSharedPreferences("phone2pc_prefs", Context.MODE_PRIVATE) }

    private val serviceConnection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
            val svc = (binder as Phone2PcService.LocalBinder).getService()
            service = svc
            isBound = true
            svc.onStateChanged = { state -> renderState(state) }
            svc.setSecurityOptions(
                binding.switchAllowRemoteControl.isChecked,
                binding.switchAutoStopOnLock.isChecked
            )
            renderState(svc.uiState)
            flushPendingConnect()
            flushPendingSharedUris()
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            service = null
            isBound = false
        }
    }

    private val notificationPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    private val cameraPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            if (granted) {
                launchQrScanner()
            } else {
                Toast.makeText(this, "Camera permission is required to scan the QR code", Toast.LENGTH_SHORT).show()
            }
        }

    private val qrScannerLauncher =
        registerForActivityResult(ScanContract()) { result ->
            val contents = result.contents ?: return@registerForActivityResult
            val target = ProtocolCodec.parseQrPairingPayload(contents)
            if (target == null) {
                Toast.makeText(this, "Invalid Phone2PC QR code", Toast.LENGTH_SHORT).show()
                return@registerForActivityResult
            }
            updatingInputsProgrammatically = true
            binding.etIp.setText(target.ips.first())
            binding.etPort.setText(target.port.toString())
            binding.etPin.setText(target.pin)
            updatingInputsProgrammatically = false
            selectedCertSha256 = target.certSha256
            connectWithTargets(target.ips, target.port, target.pin, target.certSha256)
        }

    private val screenCaptureLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            if (result.resultCode == RESULT_OK && result.data != null) {
                service?.startScreenCapture(result.resultCode, result.data!!)
            } else {
                Toast.makeText(this, "Screen capture permission denied", Toast.LENGTH_SHORT).show()
            }
        }

    private val filePickerLauncher =
        registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
            if (uris.isNotEmpty()) {
                uris.forEach { service?.sendFileUri(it) }
            }
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        binding.etIp.setText(prefs.getString("last_ip", ""))
        binding.etPort.setText(prefs.getInt("last_port", ProtocolConstants.DEFAULT_PORT).toString())
        binding.switchAllowRemoteControl.isChecked = prefs.getBoolean("allow_remote_control", true)
        binding.switchAutoStopOnLock.isChecked = prefs.getBoolean("auto_stop_on_lock", true)

        setupClicks()
        handleIncomingShareIntent(intent)

        if (!prefs.getBoolean("seen_privacy_pledge_v1", false)) {
            showPrivacyAndPermissionsDialog(firstLaunch = true)
        } else {
            maybePromptNotificationPermission()
        }

        val svcIntent = Intent(this, Phone2PcService::class.java)
        bindService(svcIntent, serviceConnection, Context.BIND_AUTO_CREATE)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIncomingShareIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        renderAccessibilityBadge(RemoteControlAccessibilityService.isEnabled())
        if (service?.uiState?.connected == true) {
            service?.sendStatusUpdate()
        }
    }

    override fun onDestroy() {
        if (isBound) {
            service?.onStateChanged = null
            unbindService(serviceConnection)
            isBound = false
        }
        bgExecutor.shutdownNow()
        super.onDestroy()
    }

    private fun setupClicks() {
        binding.etIp.doAfterTextChanged {
            if (!updatingInputsProgrammatically) selectedCertSha256 = ""
        }
        binding.etPort.doAfterTextChanged {
            if (!updatingInputsProgrammatically) selectedCertSha256 = ""
        }

        binding.btnPrivacyInfo.setOnClickListener {
            showPrivacyAndPermissionsDialog(firstLaunch = false)
        }

        binding.switchAllowRemoteControl.setOnCheckedChangeListener { _, isChecked ->
            prefs.edit().putBoolean("allow_remote_control", isChecked).apply()
            service?.setSecurityOptions(isChecked, binding.switchAutoStopOnLock.isChecked)
        }

        binding.switchAutoStopOnLock.setOnCheckedChangeListener { _, isChecked ->
            prefs.edit().putBoolean("auto_stop_on_lock", isChecked).apply()
            service?.setSecurityOptions(binding.switchAllowRemoteControl.isChecked, isChecked)
        }

        binding.btnScanQr.setOnClickListener {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                == PackageManager.PERMISSION_GRANTED
            ) {
                launchQrScanner()
            } else {
                showCameraDisclosureDialog()
            }
        }

        binding.btnDiscoverPc.setOnClickListener {
            binding.tvDiscoveredInfo.text = "Scanning Wi-Fi for Phone2PC..."
            binding.layoutDiscoveredPcs.removeAllViews()
            bgExecutor.execute {
                val pcs = LanDiscovery.discover()
                runOnUiThread {
                    if (pcs.isEmpty()) {
                        binding.tvDiscoveredInfo.text = "No PC found. Ensure both devices are on same Wi-Fi & Phone2PC is open on PC."
                    } else {
                        binding.tvDiscoveredInfo.text = "Found ${pcs.size} PC(s) — tap to fill:"
                        pcs.forEach { pc ->
                            val btn = MaterialButton(this).apply {
                                text = "${pc.name} (${pc.ips.first()}:${pc.port})"
                                setOnClickListener {
                                    updatingInputsProgrammatically = true
                                    binding.etIp.setText(pc.ips.first())
                                    binding.etPort.setText(pc.port.toString())
                                    updatingInputsProgrammatically = false
                                    selectedCertSha256 = pc.certSha256
                                    binding.etPin.requestFocus()
                                }
                            }
                            binding.layoutDiscoveredPcs.addView(btn)
                        }
                    }
                }
            }
        }

        binding.btnConnectToggle.setOnClickListener {
            val svc = service
            if (svc != null && (svc.uiState.connected || svc.uiState.connecting)) {
                svc.disconnect(keepServiceAlive = true)
            } else {
                connectUsingInputs()
            }
        }

        binding.btnScreenShareToggle.setOnClickListener {
            val svc = service ?: return@setOnClickListener
            if (svc.uiState.projectionActive) {
                svc.stopScreenCapture()
            } else {
                showScreenShareDisclosureDialog(svc.uiState.pcName)
            }
        }

        binding.btnEnableAccessibility.setOnClickListener {
            if (RemoteControlAccessibilityService.isEnabled()) {
                startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            } else {
                showAccessibilityDisclosureDialog()
            }
        }

        binding.btnSendFiles.setOnClickListener {
            filePickerLauncher.launch(arrayOf("*/*"))
        }

        binding.btnSyncClipboard.setOnClickListener {
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            val clip: ClipData? = cm.primaryClip
            val text = clip?.getItemAt(0)?.coerceToText(this)?.toString().orEmpty()
            if (text.isEmpty()) {
                Toast.makeText(this, "Clipboard is empty", Toast.LENGTH_SHORT).show()
            } else {
                service?.sendClipboardToPc(text)
            }
        }
    }

    private fun maybePromptNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED
        ) {
            MaterialAlertDialogBuilder(this)
                .setTitle("Session Notification Permission")
                .setMessage(
                    "Phone2PC uses notifications only to show when your phone is actively connected to your PC and give you a one-tap Disconnect button.\n\n" +
                        "We never send ads, spam, or collect any personal data."
                )
                .setPositiveButton("Allow") { _, _ ->
                    notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                }
                .setNegativeButton("Not Now", null)
                .show()
        }
    }

    private fun showPrivacyAndPermissionsDialog(firstLaunch: Boolean) {
        MaterialAlertDialogBuilder(this)
            .setTitle("Zero Data Collection & Security Guarantee")
            .setMessage(
                "Phone2PC works 100% offline on your own local Wi-Fi network:\n\n" +
                    "• Zero Data Collected: We do NOT collect, store, or upload your screen, files, keystrokes, clipboard, or any personal data.\n" +
                    "• No Unauthorized Actions: Every permission is used ONLY for the exact feature you trigger and stops immediately when disconnected.\n" +
                    "• Encrypted LAN (TLS + SHA-256 Pinning): Traffic between your phone and PC is encrypted end-to-end over Wi-Fi.\n\n" +
                    "Permissions:\n" +
                    "• Camera: Scans your PC's QR code only.\n" +
                    "• Screen Capture: Mirrors screen only to your paired PC.\n" +
                    "• Accessibility (Optional): Performs taps & typing only when you control your phone from your PC."
            )
            .setPositiveButton(if (firstLaunch) "I Understand" else "Close") { _, _ ->
                if (firstLaunch) {
                    prefs.edit().putBoolean("seen_privacy_pledge_v1", true).apply()
                    maybePromptNotificationPermission()
                }
            }
            .setCancelable(!firstLaunch)
            .show()
    }

    private fun showCameraDisclosureDialog() {
        MaterialAlertDialogBuilder(this)
            .setTitle("Camera Permission (QR Pairing Only)")
            .setMessage(
                "Phone2PC needs Camera access strictly to scan the pairing QR code shown on your PC.\n\n" +
                    "Photos or video are NEVER saved, recorded, or uploaded anywhere, and no data is collected."
            )
            .setPositiveButton("Continue") { _, _ ->
                cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun showScreenShareDisclosureDialog(pcName: String) {
        val target = pcName.ifBlank { "your paired PC" }
        MaterialAlertDialogBuilder(this)
            .setTitle("Screen Share Privacy Notice")
            .setMessage(
                "Your phone screen will stream ONLY to $target over encrypted local Wi-Fi (TLS).\n\n" +
                    "We do NOT record, store, or collect any screen data, and sharing stops automatically when you lock your phone or tap Disconnect."
            )
            .setPositiveButton("Start Sharing") { _, _ ->
                val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                screenCaptureLauncher.launch(mgr.createScreenCaptureIntent())
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun showAccessibilityDisclosureDialog() {
        MaterialAlertDialogBuilder(this)
            .setTitle("Remote Touch Control Disclosure")
            .setMessage(
                "Phone2PC uses Android's AccessibilityService API solely so your paired PC (over encrypted local Wi-Fi) can perform taps, swipes, navigation actions, and text typing when you control your phone.\n\n" +
                    "• We NEVER read passwords, monitor other apps, or perform unauthorized actions.\n" +
                    "• We NEVER collect or send any data outside your local Wi-Fi.\n" +
                    "• You can pause remote control anytime from the switch inside Phone2PC."
            )
            .setPositiveButton("Open Settings") { _, _ ->
                startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun launchQrScanner() {
        val options = ScanOptions().apply {
            setDesiredBarcodeFormats(ScanOptions.QR_CODE)
            setPrompt("Scan the QR code on Phone2PC Desktop")
            setBeepEnabled(false)
            setOrientationLocked(true)
        }
        qrScannerLauncher.launch(options)
    }

    private fun connectUsingInputs() {
        val ip = binding.etIp.text?.toString()?.trim().orEmpty()
        val port = binding.etPort.text?.toString()?.trim()?.toIntOrNull() ?: ProtocolConstants.DEFAULT_PORT
        val pin = binding.etPin.text?.toString()?.trim().orEmpty()

        if (ip.isEmpty() || pin.length != 6) {
            Toast.makeText(this, "Enter valid PC IP and 6-digit PIN", Toast.LENGTH_SHORT).show()
            return
        }
        connectWithTargets(listOf(ip), port, pin, selectedCertSha256)
    }

    private fun connectWithTargets(ips: List<String>, port: Int, pin: String, certSha256: String) {
        prefs.edit().putString("last_ip", ips.first()).putInt("last_port", port).apply()
        val svcIntent = Intent(this, Phone2PcService::class.java)
        ContextCompat.startForegroundService(this, svcIntent)

        val svc = service
        if (svc != null) {
            svc.connect(ips, port, pin, certSha256)
        } else {
            pendingIps = ips
            pendingPort = port
            pendingPin = pin
            pendingCertSha256 = certSha256
        }
    }

    private fun flushPendingConnect() {
        val ips = pendingIps ?: return
        val svc = service ?: return
        pendingIps = null
        svc.connect(ips, pendingPort, pendingPin, pendingCertSha256)
    }

    private fun handleIncomingShareIntent(intent: Intent?) {
        if (intent == null) return
        when (intent.action) {
            Intent.ACTION_SEND -> {
                val uri = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
                if (uri != null) {
                    pendingSharedUris.add(uri)
                    flushPendingSharedUris()
                }
            }
            Intent.ACTION_SEND_MULTIPLE -> {
                val uris = IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
                if (!uris.isNullOrEmpty()) {
                    pendingSharedUris.addAll(uris)
                    flushPendingSharedUris()
                }
            }
        }
    }

    private fun flushPendingSharedUris() {
        val svc = service ?: return
        if (!svc.uiState.connected || pendingSharedUris.isEmpty()) return
        val copy = pendingSharedUris.toList()
        pendingSharedUris.clear()
        copy.forEach { svc.sendFileUri(it) }
    }

    private fun renderState(state: ServiceUiState) {
        if (state.connected) {
            binding.tvConnectionBadge.text = "Connected: ${state.pcName}"
            binding.tvConnectionBadge.setTextColor(Color.parseColor("#86EFAC"))
            binding.btnConnectToggle.text = "Disconnect"
        } else if (state.connecting) {
            binding.tvConnectionBadge.text = "Connecting..."
            binding.tvConnectionBadge.setTextColor(Color.parseColor("#FCD34D"))
            binding.btnConnectToggle.text = "Cancel"
        } else {
            binding.tvConnectionBadge.text = "Disconnected"
            binding.tvConnectionBadge.setTextColor(Color.parseColor("#94A3B8"))
            binding.btnConnectToggle.text = "Connect to PC"
        }

        binding.btnScreenShareToggle.isEnabled = state.connected
        binding.btnScreenShareToggle.text = if (state.projectionActive) "Stop Screen Share" else "Start Screen Share"
        binding.btnSendFiles.isEnabled = state.connected
        binding.btnSyncClipboard.isEnabled = state.connected
        binding.tvActivityLog.text = state.lastLog

        renderAccessibilityBadge(state.accessibilityEnabled || RemoteControlAccessibilityService.isEnabled())
        if (state.connected) {
            flushPendingSharedUris()
        }
    }

    private fun renderAccessibilityBadge(enabled: Boolean) {
        if (enabled) {
            binding.tvAccessibilityStatus.text = "Remote Touch Control: Enabled"
            binding.tvAccessibilityStatus.setTextColor(Color.parseColor("#86EFAC"))
            binding.btnEnableAccessibility.text = "Settings"
        } else {
            binding.tvAccessibilityStatus.text = "Remote Touch Control: Disabled"
            binding.tvAccessibilityStatus.setTextColor(Color.parseColor("#FCD34D"))
            binding.btnEnableAccessibility.text = "Enable"
        }
    }
}
