package com.phone2pc.mobile.capture

import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.projection.MediaProjection
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.view.Surface
import com.phone2pc.mobile.protocol.ProtocolCodec
import com.phone2pc.mobile.protocol.ProtocolConstants
import java.io.ByteArrayOutputStream
import java.util.concurrent.atomic.AtomicBoolean

class ScreenCapturer(
    private val projection: MediaProjection,
    screenWidth: Int,
    screenHeight: Int,
    private val screenDensityDpi: Int,
    private val onEncodedPacket: (ByteArray) -> Unit,
    private val onError: (String) -> Unit
) {
    @Volatile
    var currentMode: String = "h264"
        private set

    @Volatile
    private var captureWidth: Int = screenWidth

    @Volatile
    private var captureHeight: Int = screenHeight

    private var maxDimension = 1080
    private var bitrate = 4_500_000
    private var fps = 30

    private var encoder: MediaCodec? = null
    private var inputSurface: Surface? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var drainThread: Thread? = null
    private var workerThread: HandlerThread? = null
    private var workerHandler: Handler? = null
    private val running = AtomicBoolean(false)

    private var cachedSpsPps: ByteArray? = null
    private var lastJpegMs = 0L

    fun updateScreenSize(newWidth: Int, newHeight: Int) {
        if (newWidth <= 0 || newHeight <= 0) return
        if (newWidth == captureWidth && newHeight == captureHeight) return
        captureWidth = newWidth
        captureHeight = newHeight
        if (running.get()) {
            start(currentMode, maxDimension, bitrate, fps)
        }
    }

    fun start(mode: String = "h264", maxSize: Int = 1080, targetBitrate: Int = 4_500_000, targetFps: Int = 30) {
        stop()
        currentMode = mode
        maxDimension = maxSize
        bitrate = targetBitrate
        fps = targetFps
        running.set(true)

        val (w, h) = ProtocolCodec.computeScaledSize(captureWidth, captureHeight, maxDimension)

        if (mode == "h264") {
            try {
                startH264(w, h)
                return
            } catch (e: Exception) {
                onError("H.264 failed (${e.message}), switching to JPEG fallback")
                currentMode = "jpeg"
                running.set(false)
                cleanupResources()
                running.set(true)
            }
        }
        startJpeg(w, h)
    }

    private fun startH264(width: Int, height: Int) {
        val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height).apply {
            setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
            setInteger(MediaFormat.KEY_BIT_RATE, bitrate)
            setInteger(MediaFormat.KEY_FRAME_RATE, fps)
            setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2)
        }

        val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
        codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        val surface = codec.createInputSurface()
        codec.start()

        encoder = codec
        inputSurface = surface
        cachedSpsPps = null

        virtualDisplay = projection.createVirtualDisplay(
            "Phone2PC-H264",
            width,
            height,
            screenDensityDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            surface,
            null,
            null
        )

        val thread = Thread({
            val info = MediaCodec.BufferInfo()
            while (running.get()) {
                val outIndex = try {
                    codec.dequeueOutputBuffer(info, 10_000)
                } catch (_: Exception) {
                    break
                }
                if (outIndex >= 0) {
                    try {
                        val buf = codec.getOutputBuffer(outIndex)
                        if (buf != null && info.size > 0) {
                            buf.position(info.offset)
                            buf.limit(info.offset + info.size)
                            val data = ByteArray(info.size)
                            buf.get(data)

                            val isConfig = (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0
                            val isKey = (info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0

                            if (isConfig) {
                                cachedSpsPps = data
                            } else {
                                val payload = if (isKey && cachedSpsPps != null) {
                                    cachedSpsPps!! + data
                                } else {
                                    data
                                }
                                val flags = if (isKey) ProtocolConstants.FLAG_KEYFRAME else 0.toByte()
                                val packet = ProtocolCodec.buildVideoPacket(
                                    ProtocolConstants.FRAME_H264,
                                    flags,
                                    width,
                                    height,
                                    info.presentationTimeUs,
                                    payload
                                )
                                onEncodedPacket(packet)
                            }
                        }
                    } finally {
                        try {
                            codec.releaseOutputBuffer(outIndex, false)
                        } catch (_: Exception) {
                        }
                    }
                }
            }
        }, "Phone2PC-H264-Drain")
        drainThread = thread
        thread.start()
    }

    private fun startJpeg(width: Int, height: Int) {
        val thread = HandlerThread("Phone2PC-JPEG").apply { start() }
        workerThread = thread
        val handler = Handler(thread.looper)
        workerHandler = handler

        val reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
        imageReader = reader

        val jpegStream = ByteArrayOutputStream(64 * 1024)
        val minIntervalMs = 1000L / fps.coerceIn(5, 30)

        reader.setOnImageAvailableListener({ r ->
            if (!running.get()) return@setOnImageAvailableListener
            val image = try {
                r.acquireLatestImage()
            } catch (_: Throwable) {
                null
            } ?: return@setOnImageAvailableListener

            try {
                val now = System.currentTimeMillis()
                if (now - lastJpegMs < minIntervalMs) return@setOnImageAvailableListener
                lastJpegMs = now

                val plane = image.planes[0]
                val pixelStride = plane.pixelStride
                val rowStride = plane.rowStride
                val rowPadding = rowStride - pixelStride * width
                val bitmapWidth = width + rowPadding / pixelStride

                plane.buffer.rewind()
                val rawBitmap = Bitmap.createBitmap(bitmapWidth, height, Bitmap.Config.ARGB_8888)
                rawBitmap.copyPixelsFromBuffer(plane.buffer)

                val cropped = if (bitmapWidth != width) {
                    Bitmap.createBitmap(rawBitmap, 0, 0, width, height).also { rawBitmap.recycle() }
                } else {
                    rawBitmap
                }

                jpegStream.reset()
                cropped.compress(Bitmap.CompressFormat.JPEG, 68, jpegStream)
                cropped.recycle()

                val packet = ProtocolCodec.buildVideoPacket(
                    ProtocolConstants.FRAME_JPEG,
                    ProtocolConstants.FLAG_KEYFRAME,
                    width,
                    height,
                    now * 1000L,
                    jpegStream.toByteArray()
                )
                onEncodedPacket(packet)
            } catch (_: Throwable) {
            } finally {
                try {
                    image.close()
                } catch (_: Throwable) {
                }
            }
        }, handler)

        virtualDisplay = projection.createVirtualDisplay(
            "Phone2PC-JPEG",
            width,
            height,
            screenDensityDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            reader.surface,
            null,
            handler
        )
    }

    fun requestKeyframe() {
        val codec = encoder ?: return
        try {
            val params = Bundle().apply {
                putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0)
            }
            codec.setParameters(params)
        } catch (_: Exception) {
        }
    }

    fun stop() {
        running.set(false)
        try {
            drainThread?.join(500)
        } catch (_: InterruptedException) {
        }
        drainThread = null
        cleanupResources()
    }

    private fun cleanupResources() {
        try {
            virtualDisplay?.release()
        } catch (_: Exception) {
        }
        virtualDisplay = null

        try {
            encoder?.stop()
        } catch (_: Exception) {
        }
        try {
            encoder?.release()
        } catch (_: Exception) {
        }
        encoder = null

        try {
            inputSurface?.release()
        } catch (_: Exception) {
        }
        inputSurface = null

        try {
            imageReader?.close()
        } catch (_: Exception) {
        }
        imageReader = null

        try {
            workerThread?.quitSafely()
        } catch (_: Exception) {
        }
        workerThread = null
        workerHandler = null
    }
}
