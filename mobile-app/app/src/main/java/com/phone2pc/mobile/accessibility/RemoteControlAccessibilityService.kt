package com.phone2pc.mobile.accessibility

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Path
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.DisplayMetrics
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONObject

class RemoteControlAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        var instance: RemoteControlAccessibilityService? = null
            private set

        fun isEnabled(): Boolean = instance != null
    }

    private val mainHandler = Handler(Looper.getMainLooper())

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
    }

    override fun onUnbind(intent: android.content.Intent?): Boolean {
        if (instance === this) {
            instance = null
        }
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        if (instance === this) {
            instance = null
        }
        super.onDestroy()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // Passive inspection not needed
    }

    override fun onInterrupt() {
        // Required override
    }

    private fun getScreenDimensions(): Pair<Float, Float> {
        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bounds = wm.currentWindowMetrics.bounds
            bounds.width().toFloat() to bounds.height().toFloat()
        } else {
            val metrics = DisplayMetrics()
            @Suppress("DEPRECATION")
            wm.defaultDisplay.getRealMetrics(metrics)
            metrics.widthPixels.toFloat() to metrics.heightPixels.toFloat()
        }
    }

    fun handleTouch(msg: JSONObject) {
        mainHandler.post {
            val action = msg.optString("action", "tap")
            val (w, h) = getScreenDimensions()

            fun clampX(v: Double) = (v.coerceIn(0.0, 1.0) * w).toFloat()
            fun clampY(v: Double) = (v.coerceIn(0.0, 1.0) * h).toFloat()

            when (action) {
                "tap" -> {
                    val px = clampX(msg.optDouble("x", 0.5))
                    val py = clampY(msg.optDouble("y", 0.5))
                    val path = Path().apply { moveTo(px, py) }
                    val stroke = GestureDescription.StrokeDescription(path, 0L, 45L)
                    dispatchGesture(GestureDescription.Builder().addStroke(stroke).build(), null, null)
                }
                "long_press" -> {
                    val px = clampX(msg.optDouble("x", 0.5))
                    val py = clampY(msg.optDouble("y", 0.5))
                    val duration = msg.optLong("durationMs", 600L).coerceIn(400L, 1500L)
                    val path = Path().apply { moveTo(px, py) }
                    val stroke = GestureDescription.StrokeDescription(path, 0L, duration)
                    dispatchGesture(GestureDescription.Builder().addStroke(stroke).build(), null, null)
                }
                "swipe", "scroll" -> {
                    val duration = msg.optLong("durationMs", 220L).coerceIn(60L, 1200L)
                    val points = msg.optJSONArray("points")
                    val path = Path()
                    if (points != null && points.length() >= 2) {
                        val first = points.getJSONObject(0)
                        path.moveTo(clampX(first.optDouble("x")), clampY(first.optDouble("y")))
                        for (i in 1 until points.length()) {
                            val pt = points.getJSONObject(i)
                            path.lineTo(clampX(pt.optDouble("x")), clampY(pt.optDouble("y")))
                        }
                    } else {
                        val x1 = clampX(msg.optDouble("x", 0.5))
                        val y1 = clampY(msg.optDouble("y", 0.5))
                        val x2 = clampX(msg.optDouble("x2", 0.5))
                        val y2 = clampY(msg.optDouble("y2", 0.5))
                        path.moveTo(x1, y1)
                        path.lineTo(x2, y2)
                    }
                    val stroke = GestureDescription.StrokeDescription(path, 0L, duration)
                    dispatchGesture(GestureDescription.Builder().addStroke(stroke).build(), null, null)
                }
            }
        }
    }

    fun handleNav(action: String) {
        mainHandler.post {
            when (action) {
                "back" -> performGlobalAction(GLOBAL_ACTION_BACK)
                "home" -> performGlobalAction(GLOBAL_ACTION_HOME)
                "recents" -> performGlobalAction(GLOBAL_ACTION_RECENTS)
                "notifications" -> performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS)
                "power" -> performGlobalAction(GLOBAL_ACTION_POWER_DIALOG)
                "lock" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    performGlobalAction(GLOBAL_ACTION_LOCK_SCREEN)
                }
                "screenshot" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    performGlobalAction(GLOBAL_ACTION_TAKE_SCREENSHOT)
                }
                "volume_up" -> adjustMediaVolume(AudioManager.ADJUST_RAISE)
                "volume_down" -> adjustMediaVolume(AudioManager.ADJUST_LOWER)
                "volume_mute" -> adjustMediaVolume(AudioManager.ADJUST_TOGGLE_MUTE)
            }
        }
    }

    private fun adjustMediaVolume(direction: Int) {
        val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        am.adjustStreamVolume(AudioManager.STREAM_MUSIC, direction, AudioManager.FLAG_SHOW_UI)
    }

    private fun findFocusedEditableNode(root: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
        if (root == null) return null
        val direct = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        if (direct != null) return direct
        return searchEditable(root)
    }

    private fun searchEditable(node: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        if (node.isEditable && node.isFocused) return node
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            val match = searchEditable(child)
            if (match != null) return match
        }
        return null
    }

    fun handleTextInput(msg: JSONObject) {
        mainHandler.post {
            val action = msg.optString("action", "type")
            val text = msg.optString("text", "")
            val root = rootInActiveWindow
            val focused = findFocusedEditableNode(root)

            when (action) {
                "paste" -> {
                    setClipboard(text)
                    if (focused != null) {
                        if (!focused.performAction(AccessibilityNodeInfo.ACTION_PASTE)) {
                            appendTextToNode(focused, text)
                        }
                    }
                }
                "type" -> {
                    if (focused != null) {
                        if (!appendTextToNode(focused, text)) {
                            setClipboard(text)
                            focused.performAction(AccessibilityNodeInfo.ACTION_PASTE)
                        }
                    }
                }
                "set" -> {
                    if (focused != null) {
                        val args = Bundle().apply {
                            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
                        }
                        focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
                    }
                }
                "backspace" -> {
                    if (focused != null) {
                        val showingHint = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && focused.isShowingHintText
                        val current = if (showingHint) "" else focused.text?.toString().orEmpty()
                        if (current.isNotEmpty()) {
                            val updated = current.dropLast(1)
                            val args = Bundle().apply {
                                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, updated)
                            }
                            focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
                        }
                    }
                }
                "enter" -> {
                    if (focused != null) {
                        val handled = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                            focused.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
                        } else {
                            false
                        }
                        if (!handled) {
                            appendTextToNode(focused, "\n")
                        }
                    }
                }
            }
        }
    }

    private fun appendTextToNode(node: AccessibilityNodeInfo, addition: String): Boolean {
        val existing = node.text?.toString() ?: ""
        val base = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && node.isShowingHintText) "" else existing
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, base + addition)
        }
        return node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
    }

    fun setClipboard(text: String) {
        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        cm.setPrimaryClip(ClipData.newPlainText("Phone2PC", text))
    }
}
