import React, { useEffect, useRef, useState } from 'react';

interface ScreenCanvasProps {
  deviceWidth: number;
  deviceHeight: number;
  projectionActive: boolean;
  viewOnly?: boolean;
  onTouch: (payload: Record<string, unknown>) => void;
  onTextInput: (payload: Record<string, unknown>) => void;
  onRequestKeyframe: () => void;
  onStats: (fps: number, mode: string) => void;
}

interface Ripple {
  id: number;
  xPct: number;
  yPct: number;
}

const FRAME_H264 = 0x01;
const FRAME_JPEG = 0x02;
const FLAG_KEYFRAME = 0x01;

export const ScreenCanvas: React.FC<ScreenCanvasProps> = ({
  deviceWidth,
  deviceHeight,
  projectionActive,
  viewOnly = false,
  onTouch,
  onTextInput,
  onRequestKeyframe,
  onStats,
}) => {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const decoderRef = useRef<VideoDecoder | null>(null);
  const selectedCodecRef = useRef('avc1.42E01F');
  const waitingForKeyframeRef = useRef(true);
  const lastStreamDimRef = useRef('');
  const lastFrameTypeRef = useRef(0);
  const frameCountRef = useRef(0);
  const lastModeRef = useRef('waiting');
  const [videoSize, setVideoSize] = useState({ width: deviceWidth || 1080, height: deviceHeight || 2400 });
  const [boxSize, setBoxSize] = useState<{ width: number; height: number } | null>(null);
  const [ripples, setRipples] = useState<Ripple[]>([]);

  // Pointer gesture tracking
  const gestureRef = useRef<{
    active: boolean;
    startTime: number;
    points: { x: number; y: number }[];
  }>({ active: false, startTime: 0, points: [] });
  const wheelLockRef = useRef(0);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;

    const recompute = () => {
      const availW = Math.max(120, wrapper.clientWidth - 16);
      const availH = Math.max(120, wrapper.clientHeight - 16);
      const ratio = videoSize.width / Math.max(1, videoSize.height);
      let w = availW;
      let h = w / ratio;
      if (h > availH) {
        h = availH;
        w = h * ratio;
      }
      setBoxSize({ width: Math.floor(w), height: Math.floor(h) });
    };

    recompute();
    const ro = new ResizeObserver(recompute);
    ro.observe(wrapper);
    return () => ro.disconnect();
  }, [videoSize.width, videoSize.height]);

  useEffect(() => {
    const interval = setInterval(() => {
      onStats(frameCountRef.current, lastModeRef.current);
      frameCountRef.current = 0;
    }, 1000);
    return () => clearInterval(interval);
  }, [onStats]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const pickBestCodec = async () => {
      if (typeof VideoDecoder === 'undefined') return 'avc1.42E01F';
      const candidates = ['avc1.42E028', 'avc1.420028', 'avc1.4D4028', 'avc1.42E01F'];
      for (const codec of candidates) {
        try {
          const support = await VideoDecoder.isConfigSupported({
            codec,
            optimizeForLatency: true,
            hardwareAcceleration: 'prefer-hardware',
          });
          if (support.supported) return codec;
        } catch {
          // try next codec profile
        }
      }
      return 'avc1.42E01F';
    };

    pickBestCodec().then((codec) => {
      selectedCodecRef.current = codec;
    });

    const ensureH264Decoder = () => {
      if (decoderRef.current && decoderRef.current.state === 'configured') {
        return decoderRef.current;
      }
      if (typeof VideoDecoder === 'undefined') {
        return null;
      }
      if (decoderRef.current && decoderRef.current.state !== 'closed') {
        try {
          decoderRef.current.close();
        } catch {
          // ignore
        }
      }
      const decoder = new VideoDecoder({
        output: (videoFrame) => {
          const w = videoFrame.displayWidth || videoFrame.codedWidth;
          const h = videoFrame.displayHeight || videoFrame.codedHeight;
          if (w > 0 && h > 0 && (canvas.width !== w || canvas.height !== h)) {
            canvas.width = w;
            canvas.height = h;
            setVideoSize({ width: w, height: h });
          }
          ctx.drawImage(videoFrame, 0, 0, canvas.width, canvas.height);
          videoFrame.close();
          frameCountRef.current += 1;
        },
        error: () => {
          waitingForKeyframeRef.current = true;
          onRequestKeyframe();
        },
      });
      decoder.configure({
        codec: selectedCodecRef.current,
        optimizeForLatency: true,
        hardwareAcceleration: 'prefer-hardware',
      });
      decoderRef.current = decoder;
      waitingForKeyframeRef.current = true;
      return decoder;
    };

    const unsubscribe = window.phone2pc.onVideoFrame((rawFrame) => {
      const bytes = rawFrame instanceof Uint8Array ? rawFrame : new Uint8Array(rawFrame);
      if (bytes.byteLength < 15) return;

      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const frameType = view.getUint8(0);
      const flags = view.getUint8(1);
      const width = view.getUint16(2, false);
      const height = view.getUint16(4, false);
      const timestampUs = Number(view.getBigInt64(6, false));
      const payload = bytes.subarray(14);

      if (frameType === FRAME_H264) {
        lastModeRef.current = 'H.264';
        const isKey = (flags & FLAG_KEYFRAME) !== 0;
        const dimKey = `${width}x${height}`;
        if (
          lastFrameTypeRef.current !== FRAME_H264 ||
          (lastStreamDimRef.current && lastStreamDimRef.current !== dimKey)
        ) {
          waitingForKeyframeRef.current = true;
          if (!isKey) onRequestKeyframe();
        }
        lastFrameTypeRef.current = FRAME_H264;
        lastStreamDimRef.current = dimKey;

        const decoder = ensureH264Decoder();
        if (!decoder) return;

        if (waitingForKeyframeRef.current) {
          if (!isKey) {
            return;
          }
          waitingForKeyframeRef.current = false;
        }

        try {
          const chunk = new EncodedVideoChunk({
            type: isKey ? 'key' : 'delta',
            timestamp: timestampUs >= 0 ? timestampUs : performance.now() * 1000,
            data: payload,
          });
          decoder.decode(chunk);
        } catch {
          waitingForKeyframeRef.current = true;
          onRequestKeyframe();
        }
      } else if (frameType === FRAME_JPEG) {
        lastFrameTypeRef.current = FRAME_JPEG;
        lastModeRef.current = 'JPEG';
        const blob = new Blob([new Uint8Array(payload)], { type: 'image/jpeg' });
        createImageBitmap(blob)
          .then((bitmap) => {
            const w = width || bitmap.width;
            const h = height || bitmap.height;
            if (canvas.width !== w || canvas.height !== h) {
              canvas.width = w;
              canvas.height = h;
              setVideoSize({ width: w, height: h });
            }
            ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            bitmap.close();
            frameCountRef.current += 1;
          })
          .catch(() => {
            // ignore corrupt frame
          });
      }
    });

    return () => {
      unsubscribe();
      if (decoderRef.current && decoderRef.current.state !== 'closed') {
        try {
          decoderRef.current.close();
        } catch {
          // ignore
        }
      }
      decoderRef.current = null;
    };
  }, [onRequestKeyframe]);

  const toNormalized = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    return { x, y };
  };

  const addRipple = (x: number, y: number) => {
    const id = Date.now() + Math.random();
    setRipples((prev) => [...prev.slice(-4), { id, xPct: x * 100, yPct: y * 100 }]);
    setTimeout(() => {
      setRipples((prev) => prev.filter((r) => r.id !== id));
    }, 380);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (viewOnly || e.button !== 0) return;
    e.currentTarget.focus();
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = toNormalized(e);
    gestureRef.current = {
      active: true,
      startTime: performance.now(),
      points: [pt],
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!gestureRef.current.active) return;
    const pt = toNormalized(e);
    const pts = gestureRef.current.points;
    const last = pts[pts.length - 1];
    const dist = Math.hypot(pt.x - last.x, pt.y - last.y);
    if (dist > 0.008 && pts.length < 24) {
      pts.push(pt);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!gestureRef.current.active) return;
    const pt = toNormalized(e);
    const { startTime, points } = gestureRef.current;
    gestureRef.current.active = false;
    points.push(pt);

    const start = points[0];
    const end = points[points.length - 1];
    const totalDist = Math.hypot(end.x - start.x, end.y - start.y);
    const durationMs = Math.round(performance.now() - startTime);

    addRipple(end.x, end.y);

    if (totalDist < 0.015) {
      if (durationMs >= 380) {
        onTouch({ type: 'touch', action: 'long_press', x: end.x, y: end.y, durationMs: Math.min(durationMs, 1200) });
      } else {
        onTouch({ type: 'touch', action: 'tap', x: end.x, y: end.y });
      }
    } else {
      onTouch({
        type: 'touch',
        action: 'swipe',
        x: start.x,
        y: start.y,
        x2: end.x,
        y2: end.y,
        points,
        durationMs: Math.max(80, Math.min(durationMs, 900)),
      });
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (viewOnly) return;
    const now = performance.now();
    if (now - wheelLockRef.current < 140) return;
    wheelLockRef.current = now;

    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    const delta = e.deltaY > 0 ? -0.18 : 0.18;
    const y2 = Math.min(0.95, Math.max(0.05, y + delta));
    onTouch({
      type: 'touch',
      action: 'swipe',
      x,
      y,
      x2: x,
      y2,
      durationMs: 140,
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (viewOnly) return;
    if (e.ctrlKey && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      window.phone2pc.readPcClipboard().then((txt) => {
        if (txt) onTextInput({ type: 'text_input', action: 'paste', text: txt });
      });
      return;
    }
    if (e.key === 'Backspace') {
      e.preventDefault();
      onTextInput({ type: 'text_input', action: 'backspace' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      onTextInput({ type: 'text_input', action: 'enter' });
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      onTextInput({ type: 'text_input', action: 'type', text: e.key });
    }
  };

  const bezelStyle: React.CSSProperties = boxSize
    ? { width: `${boxSize.width}px`, height: `${boxSize.height}px` }
    : { aspectRatio: `${videoSize.width} / ${videoSize.height}` };

  return (
    <div ref={wrapperRef} className="phone-frame-wrapper">
      <div className="phone-bezel" style={bezelStyle}>
        <canvas
          ref={canvasRef}
          tabIndex={0}
          width={videoSize.width}
          height={videoSize.height}
          className="phone-canvas"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={() => {
            gestureRef.current.active = false;
          }}
          onWheel={handleWheel}
          onKeyDown={handleKeyDown}
          onContextMenu={(e) => e.preventDefault()}
        />
        {ripples.map((r) => (
          <span
            key={r.id}
            className="touch-ripple"
            style={{ left: `${r.xPct}%`, top: `${r.yPct}%` }}
          />
        ))}
        {!projectionActive && (
          <div className="stream-placeholder">
            <div className="pulse-dot" />
            <p className="placeholder-title">Screen Stream Paused</p>
            <p className="placeholder-sub">
              Tap &ldquo;Start Screen Share&rdquo; on your phone or press Start Stream below.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
