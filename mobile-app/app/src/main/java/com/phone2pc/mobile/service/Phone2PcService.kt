package com.phone2pc.mobile.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.hardware.display.DisplayManager
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Binder
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.DisplayMetrics
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.phone2pc.mobile.MainActivity
import com.phone2pc.mobile.R
import com.phone2pc.mobile.accessibility.RemoteControlAccessibilityService
import com.phone2pc.mobile.capture.ScreenCapturer
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.BufferedSink
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

data class ServiceUiState(
    val connected: Boolean = false,
    val connecting: Boolean = false,
    val pcName: String = "",
    val projectionActive: Boolean = false,
    val accessibilityEnabled: Boolean = false,
    val lastLog: String = "Ready"
)

class Phone2PcService : Service() {

    inner class LocalBinder : Binder() {
        fun getService(): Phone2PcService = this@Phone2PcService
    }

    companion object {
        private const val CHANNEL_ID = "phone2pc_session"
        private const val NOTIF_ID = 1001
        private const val ACTION_DISCONNECT = "com.phone2pc.mobile.ACTION_DISCONNECT"
    }

    private val binder = LocalBinder()
    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioExecutor = Executors.newCachedThreadPool()

    private var activeHttpClient: OkHttpClient? = null
    private var fileTransferClient: OkHttpClient? = null
    private var webSocket: WebSocket? = null
    private var mediaProjection: MediaProjection? = null
    private var screenCapturer: ScreenCapturer? = null
    private var displayListener: DisplayManager.DisplayListener? = null

    private var candidateIps: List<String> = emptyList()
    private var candidateIpIndex = 0
    private var activeIp: String = ""
    private var activePort: Int = 45678
    private var activePin: String = ""
    private var expectedCertSha256: String = ""
    @Volatile
    private var pinnedSessionSha256: String = ""

    private var sessionToken: String = ""
    private var preferredMode = "h264"
    private var preferredMaxSize = 1080
    private var preferredBitrate = 4_500_000
    private var preferredFps = 30
    private var lastKnownWidth = 0
    private var lastKnownHeight = 0

    @Volatile
    var remoteControlAllowed: Boolean = true
        private set

    @Volatile
    var autoStopOnScreenOff: Boolean = true
        private set

    private var screenOffReceiver: BroadcastReceiver? = null

    @Volatile
    var uiState = ServiceUiState()
        private set

    var onStateChanged: ((ServiceUiState) -> Unit)? = null

    private val statusRunnable = object : Runnable {
        override fun run() {
            if (uiState.connected) {
                sendStatusUpdate()
                mainHandler.postDelayed(this, 3500L)
            } else {
                updateState { copy(accessibilityEnabled = RemoteControlAccessibilityService.isEnabled()) }
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        registerDisplayRotationListener()
        registerScreenOffReceiver()
    }

    override fun onBind(intent: Intent?): IBinder = binder

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_DISCONNECT) {
            disconnect(keepServiceAlive = false)
            return START_NOT_STICKY
        }
        startForegroundWithType(hasProjection = mediaProjection != null)
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        unregisterScreenOffReceiver()
        unregisterDisplayRotationListener()
        disconnect(keepServiceAlive = true)
        activeHttpClient?.connectionPool?.evictAll()
        activeHttpClient?.dispatcher?.executorService?.shutdown()
        ioExecutor.shutdownNow()
        super.onDestroy()
    }

    fun setSecurityOptions(allowRemoteControl: Boolean, autoStopOnLock: Boolean) {
        remoteControlAllowed = allowRemoteControl
        autoStopOnScreenOff = autoStopOnLock
        if (uiState.connected) {
            sendStatusUpdate()
        }
    }

    private fun registerScreenOffReceiver() {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                if (intent?.action == Intent.ACTION_SCREEN_OFF && autoStopOnScreenOff && mediaProjection != null) {
                    stopScreenCapture()
                    updateState { copy(lastLog = "Screen share auto-stopped for privacy on lock") }
                }
            }
        }
        screenOffReceiver = receiver
        ContextCompat.registerReceiver(
            this,
            receiver,
            IntentFilter(Intent.ACTION_SCREEN_OFF),
            ContextCompat.RECEIVER_NOT_EXPORTED
        )
    }

    private fun unregisterScreenOffReceiver() {
        screenOffReceiver?.let {
            try {
                unregisterReceiver(it)
            } catch (_: Exception) {
            }
        }
        screenOffReceiver = null
    }

    private fun registerDisplayRotationListener() {
        val dm = getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
        val listener = object : DisplayManager.DisplayListener {
            override fun onDisplayAdded(displayId: Int) {}
            override fun onDisplayRemoved(displayId: Int) {}
            override fun onDisplayChanged(displayId: Int) {
                if (mediaProjection == null || screenCapturer == null) return
                val (w, h, _) = getScreenMetrics()
                if (w != lastKnownWidth || h != lastKnownHeight) {
                    lastKnownWidth = w
                    lastKnownHeight = h
                    screenCapturer?.updateScreenSize(w, h)
                    sendStatusUpdate()
                }
            }
        }
        displayListener = listener
        dm.registerDisplayListener(listener, mainHandler)
    }

    private fun unregisterDisplayRotationListener() {
        val dm = getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
        displayListener?.let { dm.unregisterDisplayListener(it) }
        displayListener = null
    }

    private fun startForegroundWithType(hasProjection: Boolean) {
        val notification = buildNotification(
            if (uiState.connected) "Connected to ${uiState.pcName} (TLS)" else "Phone2PC background service active"
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val fgsType = if (hasProjection && Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION or ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            } else {
                0
            }
            if (fgsType != 0) {
                startForeground(NOTIF_ID, notification, fgsType)
            } else {
                startForeground(NOTIF_ID, notification)
            }
        } else {
            startForeground(NOTIF_ID, notification)
        }
    }

    private fun createNotificationChannel() {
        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Phone2PC Session",
            NotificationManager.IMPORTANCE_LOW
        )
        mgr.createNotificationChannel(channel)
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE
        )
        val disconnectIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, Phone2PcService::class.java).apply { action = ACTION_DISCONNECT },
            PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Phone2PC")
            .setContentText(text)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentIntent(openIntent)
            .addAction(0, "Disconnect", disconnectIntent)
            .setOngoing(true)
            .build()
    }

    private fun updateNotification(text: String) {
        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        mgr.notify(NOTIF_ID, buildNotification(text))
    }

    private fun updateState(transform: ServiceUiState.() -> ServiceUiState) {
        val next = uiState.transform()
        uiState = next
        mainHandler.post { onStateChanged?.invoke(next) }
    }

    private fun buildPinnedTlsClients(expectedSha: String): Pair<OkHttpClient, OkHttpClient> {
        val trustManager = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                val leaf = chain?.firstOrNull() ?: throw CertificateException("Empty server certificate")
                val digest = MessageDigest.getInstance("SHA-256").digest(leaf.encoded)
                val actualSha = digest.joinToString("") { "%02x".format(it) }
                val targetSha = expectedSha.ifEmpty { pinnedSessionSha256 }
                if (targetSha.isNotEmpty() && !actualSha.equals(targetSha, ignoreCase = true)) {
                    throw CertificateException("TLS certificate fingerprint mismatch")
                }
                if (pinnedSessionSha256.isEmpty()) {
                    pinnedSessionSha256 = actualSha
                }
            }

            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }

        val sslContext = SSLContext.getInstance("TLS")
        sslContext.init(null, arrayOf<TrustManager>(trustManager), SecureRandom())

        val wsClient = OkHttpClient.Builder()
            .sslSocketFactory(sslContext.socketFactory, trustManager)
            .hostnameVerifier { _, _ -> true }
            .connectTimeout(3, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .pingInterval(15, TimeUnit.SECONDS)
            .build()

        val httpFileClient = wsClient.newBuilder()
            .readTimeout(60, TimeUnit.SECONDS)
            .build()

        return wsClient to httpFileClient
    }

    fun connect(ips: List<String>, port: Int, pin: String, certSha256: String = "") {
        val cleanIps = ips.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
        if (cleanIps.isEmpty()) return

        disconnect(keepServiceAlive = true)
        candidateIps = cleanIps
        candidateIpIndex = 0
        activePort = port
        activePin = pin.trim()
        expectedCertSha256 = certSha256.trim().lowercase()
        pinnedSessionSha256 = expectedCertSha256

        val (wsClient, fileClient) = buildPinnedTlsClients(expectedCertSha256)
        activeHttpClient = wsClient
        fileTransferClient = fileClient

        startForegroundWithType(hasProjection = mediaProjection != null)
        attemptConnectNextIp()
    }

    private fun attemptConnectNextIp() {
        val client = activeHttpClient ?: return
        if (candidateIpIndex >= candidateIps.size) {
            handleDisconnected("Could not reach PC on any LAN IP")
            return
        }

        activeIp = candidateIps[candidateIpIndex]
        updateState {
            copy(
                connected = false,
                connecting = true,
                accessibilityEnabled = RemoteControlAccessibilityService.isEnabled(),
                lastLog = "Connecting securely to $activeIp:$activePort..."
            )
        }

        val request = Request.Builder()
            .url("wss://$activeIp:$activePort/ws")
            .build()

        webSocket = client.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                val (w, h, _) = getScreenMetrics()
                lastKnownWidth = w
                lastKnownHeight = h
                val (bat, charging) = getBatteryStats()
                val hello = JSONObject().apply {
                    put("type", "hello")
                    put("pin", activePin)
                    put("deviceName", Build.MANUFACTURER.replaceFirstChar { it.uppercase() } + " " + Build.MODEL)
                    put("model", Build.MODEL)
                    put("androidVersion", Build.VERSION.RELEASE)
                    put("screenWidth", w)
                    put("screenHeight", h)
                    put("batteryLevel", bat)
                    put("isCharging", charging)
                    put("accessibilityEnabled", RemoteControlAccessibilityService.isEnabled())
                    put("remoteControlAllowed", remoteControlAllowed)
                    put("projectionActive", mediaProjection != null)
                }
                webSocket.send(hello.toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                handleServerMessage(text)
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                handleDisconnected("Disconnected ($reason)")
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (!uiState.connected && uiState.connecting && candidateIpIndex + 1 < candidateIps.size) {
                    candidateIpIndex += 1
                    mainHandler.post { attemptConnectNextIp() }
                } else {
                    handleDisconnected("Connection failed: ${t.message}")
                }
            }
        })
    }

    private fun handleDisconnected(reason: String) {
        stopScreenCapture()
        sessionToken = ""
        webSocket = null
        mainHandler.removeCallbacks(statusRunnable)
        updateState {
            copy(
                connected = false,
                connecting = false,
                pcName = "",
                projectionActive = false,
                lastLog = reason
            )
        }
        updateNotification("Phone2PC disconnected")
    }

    fun disconnect(keepServiceAlive: Boolean = false) {
        mainHandler.removeCallbacks(statusRunnable)
        val wasConnecting = uiState.connecting && !uiState.connected
        candidateIps = emptyList()
        stopScreenCapture()
        try {
            if (wasConnecting) {
                webSocket?.cancel()
            } else {
                webSocket?.close(1000, "Client disconnected")
            }
        } catch (_: Exception) {
        }
        webSocket = null
        sessionToken = ""
        pinnedSessionSha256 = ""
        updateState {
            copy(
                connected = false,
                connecting = false,
                pcName = "",
                projectionActive = false,
                lastLog = "Disconnected"
            )
        }
        if (!keepServiceAlive) {
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
        }
    }

    private fun handleServerMessage(raw: String) {
        val msg = try {
            JSONObject(raw)
        } catch (_: Exception) {
            return
        }

        when (msg.optString("type")) {
            "hello_ack" -> {
                if (msg.optBoolean("ok", false)) {
                    sessionToken = msg.optString("sessionToken", "")
                    val pcName = msg.optString("pcName", activeIp)
                    val shortFp = pinnedSessionSha256.take(12).uppercase()
                    updateState {
                        copy(
                            connected = true,
                            connecting = false,
                            pcName = pcName,
                            accessibilityEnabled = RemoteControlAccessibilityService.isEnabled(),
                            lastLog = if (shortFp.isNotEmpty()) {
                                "Paired with $pcName (TLS: $shortFp)"
                            } else {
                                "Paired securely with $pcName"
                            }
                        )
                    }
                    updateNotification("Connected to $pcName (TLS)")
                    mainHandler.post(statusRunnable)
                } else {
                    val reason = msg.optString("reason", "Authentication rejected")
                    webSocket?.close(4003, reason)
                    updateState { copy(connected = false, connecting = false, lastLog = "Auth failed: $reason") }
                }
            }
            "touch" -> if (remoteControlAllowed) {
                val svc = RemoteControlAccessibilityService.instance
                if (svc != null) {
                    svc.handleTouch(msg)
                } else {
                    updateState { copy(lastLog = "Enable Accessibility Service to allow PC touch") }
                }
            }
            "nav" -> if (remoteControlAllowed) {
                val svc = RemoteControlAccessibilityService.instance
                if (svc != null) {
                    svc.handleNav(msg.optString("action"))
                } else {
                    updateState { copy(lastLog = "Enable Accessibility Service to use PC nav keys") }
                }
            }
            "text_input" -> if (remoteControlAllowed) {
                RemoteControlAccessibilityService.instance?.handleTextInput(msg)
            }
            "clipboard_set" -> if (remoteControlAllowed) {
                val txt = msg.optString("text", "")
                mainHandler.post {
                    RemoteControlAccessibilityService.instance?.setClipboard(txt)
                    updateState { copy(lastLog = "Clipboard synced from PC") }
                }
            }
            "stream_control" -> {
                when (msg.optString("action")) {
                    "stop" -> stopScreenCapture()
                    "request_keyframe" -> screenCapturer?.requestKeyframe()
                    "set_quality" -> {
                        preferredMode = msg.optString("mode", preferredMode)
                        preferredMaxSize = msg.optInt("maxSize", preferredMaxSize)
                        preferredBitrate = msg.optInt("bitrate", preferredBitrate)
                        preferredFps = msg.optInt("fps", preferredFps)
                        screenCapturer?.start(preferredMode, preferredMaxSize, preferredBitrate, preferredFps)
                        sendStatusUpdate()
                    }
                    "start" -> {
                        updateState { copy(lastLog = "PC requested screen share — tap Start Screen Share") }
                        updateNotification("PC requested Screen Share — tap to open Phone2PC")
                    }
                }
            }
            "file_incoming" -> {
                val transferId = msg.optString("transferId")
                val fileName = msg.optString("fileName")
                val fileSize = msg.optLong("fileSize", 0L)
                val downloadPath = msg.optString("downloadPath")
                if (transferId.isNotEmpty() && downloadPath.isNotEmpty()) {
                    downloadIncomingFile(transferId, fileName, fileSize, downloadPath)
                }
            }
        }
    }

    fun startScreenCapture(resultCode: Int, data: Intent) {
        startForegroundWithType(hasProjection = true)
        val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val projection = mgr.getMediaProjection(resultCode, data) ?: run {
            updateState { copy(lastLog = "Failed to acquire MediaProjection") }
            return
        }

        projection.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
                mainHandler.post { stopScreenCapture() }
            }
        }, mainHandler)

        mediaProjection = projection
        val (w, h, dpi) = getScreenMetrics()
        lastKnownWidth = w
        lastKnownHeight = h

        val capturer = ScreenCapturer(
            projection = projection,
            screenWidth = w,
            screenHeight = h,
            screenDensityDpi = dpi,
            onEncodedPacket = { packet ->
                val ws = webSocket
                if (ws != null && ws.queueSize() < 4 * 1024 * 1024) {
                    ws.send(packet.toByteString(0, packet.size))
                }
            },
            onError = { err ->
                updateState { copy(lastLog = err) }
            }
        )
        screenCapturer = capturer
        capturer.start(preferredMode, preferredMaxSize, preferredBitrate, preferredFps)

        updateState { copy(projectionActive = true, lastLog = "Sharing screen (${capturer.currentMode.uppercase()})") }
        sendStatusUpdate()
    }

    fun stopScreenCapture() {
        screenCapturer?.stop()
        screenCapturer = null
        val proj = mediaProjection
        mediaProjection = null
        try {
            proj?.stop()
        } catch (_: Exception) {
        }
        updateState { copy(projectionActive = false) }
        if (uiState.connected) {
            sendStatusUpdate()
        }
    }

    fun sendStatusUpdate() {
        val ws = webSocket ?: return
        val (w, h, _) = getScreenMetrics()
        val (bat, charging) = getBatteryStats()
        val msg = JSONObject().apply {
            put("type", "status")
            put("batteryLevel", bat)
            put("isCharging", charging)
            put("screenWidth", w)
            put("screenHeight", h)
            put("accessibilityEnabled", RemoteControlAccessibilityService.isEnabled())
            put("remoteControlAllowed", remoteControlAllowed)
            put("projectionActive", mediaProjection != null)
            put("streamMode", screenCapturer?.currentMode ?: preferredMode)
        }
        ws.send(msg.toString())
        updateState { copy(accessibilityEnabled = RemoteControlAccessibilityService.isEnabled()) }
    }

    fun sendClipboardToPc(text: String) {
        if (text.isEmpty()) return
        val ws = webSocket ?: return
        val msg = JSONObject().apply {
            put("type", "clipboard_update")
            put("text", text)
        }
        ws.send(msg.toString())
        updateState { copy(lastLog = "Sent clipboard text to PC") }
    }

    fun sendFileUri(uri: Uri) {
        val client = fileTransferClient
        if (!uiState.connected || sessionToken.isEmpty() || client == null) {
            updateState { copy(lastLog = "Connect to PC before sending files") }
            return
        }
        ioExecutor.execute {
            val (fileName, fileSize) = queryFileMeta(uri)
            val transferId = UUID.randomUUID().toString()
            updateState { copy(lastLog = "Sending $fileName...") }

            try {
                val encodedName = URLEncoder.encode(fileName, "UTF-8")
                val url = "https://$activeIp:$activePort/api/files/upload?name=$encodedName&size=$fileSize&transferId=$transferId"

                val body = object : RequestBody() {
                    override fun contentType() = "application/octet-stream".toMediaType()
                    override fun contentLength() = if (fileSize > 0) fileSize else -1L
                    override fun writeTo(sink: BufferedSink) {
                        contentResolver.openInputStream(uri)?.use { input ->
                            val buffer = ByteArray(64 * 1024)
                            var totalSent = 0L
                            var lastReport = 0L
                            while (true) {
                                val read = input.read(buffer)
                                if (read == -1) break
                                sink.write(buffer, 0, read)
                                totalSent += read
                                if (totalSent - lastReport >= 262_144) {
                                    lastReport = totalSent
                                    val reportedTotal = if (fileSize > 0) fileSize else totalSent
                                    sendTransferProgress(transferId, "phone_to_pc", fileName, totalSent, reportedTotal, "in_progress")
                                }
                            }
                        } ?: throw IllegalStateException("Cannot open file")
                    }
                }

                val req = Request.Builder()
                    .url(url)
                    .header("Authorization", "Bearer $sessionToken")
                    .post(body)
                    .build()
                client.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) {
                        throw IllegalStateException("HTTP ${resp.code}")
                    }
                }
                updateState { copy(lastLog = "Sent $fileName to PC") }
            } catch (e: Exception) {
                sendTransferProgress(transferId, "phone_to_pc", fileName, 0, fileSize, "failed", e.message)
                updateState { copy(lastLog = "Send failed ($fileName): ${e.message}") }
            }
        }
    }

    private fun downloadIncomingFile(transferId: String, fileName: String, fileSize: Long, downloadPath: String) {
        val client = fileTransferClient ?: return
        ioExecutor.execute {
            val safeName = File(fileName).name.replace(Regex("[\\\\/:*?\"<>|\\x00-\\x1F]"), "_").ifBlank {
                "file_${System.currentTimeMillis()}"
            }
            updateState { copy(lastLog = "Receiving $safeName...") }
            try {
                val url = "https://$activeIp:$activePort$downloadPath"
                val req = Request.Builder()
                    .url(url)
                    .header("Authorization", "Bearer $sessionToken")
                    .get()
                    .build()
                client.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) throw IllegalStateException("HTTP ${resp.code}")
                    val bodyStream = resp.body?.byteStream() ?: throw IllegalStateException("Empty body")

                    saveStreamToDownloads(safeName, bodyStream) { received ->
                        sendTransferProgress(transferId, "pc_to_phone", safeName, received, fileSize, "in_progress")
                    }
                }
                sendTransferProgress(transferId, "pc_to_phone", safeName, fileSize, fileSize, "completed")
                updateState { copy(lastLog = "Saved $safeName to Downloads/Phone2PC") }
            } catch (e: Exception) {
                sendTransferProgress(transferId, "pc_to_phone", safeName, 0, fileSize, "failed", e.message)
                updateState { copy(lastLog = "Receive failed ($safeName): ${e.message}") }
            }
        }
    }

    private fun saveStreamToDownloads(
        fileName: String,
        input: java.io.InputStream,
        onProgress: (Long) -> Unit
    ) {
        val buf = ByteArray(64 * 1024)
        var total = 0L
        var lastEmit = 0L

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, fileName)
                put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/Phone2PC")
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: throw IllegalStateException("MediaStore insert failed")
            contentResolver.openOutputStream(uri)?.use { out ->
                while (true) {
                    val read = input.read(buf)
                    if (read == -1) break
                    out.write(buf, 0, read)
                    total += read
                    if (total - lastEmit >= 262_144) {
                        lastEmit = total
                        onProgress(total)
                    }
                }
            }
            values.clear()
            values.put(MediaStore.Downloads.IS_PENDING, 0)
            contentResolver.update(uri, values, null, null)
        } else {
            @Suppress("DEPRECATION")
            val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "Phone2PC")
            if (!dir.exists()) dir.mkdirs()
            val outFile = resolveUniqueFile(dir, fileName)
            FileOutputStream(outFile).use { out ->
                while (true) {
                    val read = input.read(buf)
                    if (read == -1) break
                    out.write(buf, 0, read)
                    total += read
                    if (total - lastEmit >= 262_144) {
                        lastEmit = total
                        onProgress(total)
                    }
                }
            }
        }
    }

    private fun resolveUniqueFile(dir: File, fileName: String): File {
        var candidate = File(dir, fileName)
        if (!candidate.exists()) return candidate
        val dot = fileName.lastIndexOf('.')
        val stem = if (dot > 0) fileName.substring(0, dot) else fileName
        val ext = if (dot > 0) fileName.substring(dot) else ""
        var counter = 1
        while (candidate.exists()) {
            candidate = File(dir, "$stem ($counter)$ext")
            counter++
        }
        return candidate
    }

    private fun sendTransferProgress(
        transferId: String,
        direction: String,
        fileName: String,
        bytes: Long,
        total: Long,
        status: String,
        error: String? = null
    ) {
        val msg = JSONObject().apply {
            put("type", "transfer_progress")
            put("transferId", transferId)
            put("direction", direction)
            put("fileName", fileName)
            put("bytesTransferred", bytes)
            put("totalBytes", total)
            put("status", status)
            if (error != null) put("error", error)
        }
        webSocket?.send(msg.toString())
    }

    private fun queryFileMeta(uri: Uri): Pair<String, Long> {
        var name = "file_${System.currentTimeMillis()}"
        var size = 0L
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)
            ?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (nameIdx >= 0) name = cursor.getString(nameIdx) ?: name
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) size = cursor.getLong(sizeIdx)
                }
            }
        return name to size
    }

    private fun getScreenMetrics(): Triple<Int, Int, Int> {
        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val dpi = resources.displayMetrics.densityDpi
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bounds = wm.currentWindowMetrics.bounds
            Triple(bounds.width(), bounds.height(), dpi)
        } else {
            val metrics = DisplayMetrics()
            @Suppress("DEPRECATION")
            wm.defaultDisplay.getRealMetrics(metrics)
            Triple(metrics.widthPixels, metrics.heightPixels, metrics.densityDpi)
        }
    }

    private fun getBatteryStats(): Pair<Int, Boolean> {
        val bm = getSystemService(Context.BATTERY_SERVICE) as BatteryManager
        val pct = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        val charging = bm.isCharging
        return pct to charging
    }
}
