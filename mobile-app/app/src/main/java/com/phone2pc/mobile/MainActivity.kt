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
import com.google.android.material.button.MaterialButton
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
    private var pendingSharedUris = mutableListOf<Uri>()

    private val prefs by lazy { getSharedPreferences("phone2pc_prefs", Context.MODE_PRIVATE) }

    private val serviceConnection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
            val svc = (binder as Phone2PcService.LocalBinder).getService()
            service = svc
            isBound = true
            svc.onStateChanged = { state -> renderState(state) }
            renderState(svc.uiState)
            flushPendingSharedUris()
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            service = null
            isBound = false
        }
    }

    private val notificationPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    private val qrScannerLauncher =
        registerForActivityResult(ScanContract()) { result ->
            val contents = result.contents ?: return@registerForActivityResult
            val target = ProtocolCodec.parseQrPairingPayload(contents)
            if (target == null) {
                Toast.makeText(this, "Invalid Phone2PC QR code", Toast.LENGTH_SHORT).show()
                return@registerForActivityResult
            }
            binding.etIp.setText(target.ips.first())
            binding.etPort.setText(target.port.toString())
            binding.etPin.setText(target.pin)
            connectUsingInputs()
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

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED
            ) {
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }

        setupClicks()
        handleIncomingShareIntent(intent)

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
        binding.btnScanQr.setOnClickListener {
            val options = ScanOptions().apply {
                setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                setPrompt("Scan the QR code on Phone2PC Desktop")
                setBeepEnabled(false)
                setOrientationLocked(true)
            }
            qrScannerLauncher.launch(options)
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
                                    binding.etIp.setText(pc.ips.first())
                                    binding.etPort.setText(pc.port.toString())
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
            val svc = service ?: return@setOnClickListener
            if (svc.uiState.connected || svc.uiState.connecting) {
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
                val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                screenCaptureLauncher.launch(mgr.createScreenCaptureIntent())
            }
        }

        binding.btnEnableAccessibility.setOnClickListener {
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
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

    private fun connectUsingInputs() {
        val ip = binding.etIp.text?.toString()?.trim().orEmpty()
        val port = binding.etPort.text?.toString()?.trim()?.toIntOrNull() ?: ProtocolConstants.DEFAULT_PORT
        val pin = binding.etPin.text?.toString()?.trim().orEmpty()

        if (ip.isEmpty() || pin.length != 6) {
            Toast.makeText(this, "Enter valid PC IP and 6-digit PIN", Toast.LENGTH_SHORT).show()
            return
        }

        prefs.edit().putString("last_ip", ip).putInt("last_port", port).apply()
        val svcIntent = Intent(this, Phone2PcService::class.java)
        ContextCompat.startForegroundService(this, svcIntent)
        service?.connect(ip, port, pin)
    }

    private fun handleIncomingShareIntent(intent: Intent?) {
        if (intent == null) return
        if (intent.action == Intent.ACTION_SEND) {
            @Suppress("DEPRECATION")
            val uri = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
            if (uri != null) {
                pendingSharedUris.add(uri)
                flushPendingSharedUris()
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
