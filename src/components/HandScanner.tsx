import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Clock, Loader2, Pause, Play, X } from '../icons';
import { createHandTracker, type HandSighting, type HandTracker } from '../services/handTracker';
import { scene3DBridge, store3DActions, use3DStore } from '../stores';
import type { HandSide } from '../utils/mannequinBody';
import { matchHands } from '../utils/handTracking';
import { isImeComposing, useI18n } from '../i18n';

const CAMERA_KEY = 'ink_studio_hand_scanner_camera';
const NOTICE_KEY = 'ink_studio_hand_scanner_notice_seen';
const WIDTH = 300;
/** Time to get a pose right when no hand is free for the mouse */
const DELAY_S = 5;

/** Points of the outline that belong together, wrist first */
const LINES = [
  [0, 1, 2, 3, 4],
  [0, 5, 6, 7, 8],
  [5, 9, 10, 11, 12],
  [9, 13, 14, 15, 16],
  [13, 17, 18, 19, 20],
  [0, 17],
];

const readSetting = (key: string): string => {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
};
const writeSetting = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Asked again next time
  }
};

type Problem = 'denied' | 'missing' | 'busy' | 'failed';

function problemOf(err: unknown): Problem {
  switch (err instanceof DOMException ? err.name : '') {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'denied';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'missing';
    case 'NotReadableError':
    case 'AbortError':
      return 'busy';
    default:
      return 'failed';
  }
}

async function openCamera(deviceId: string): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('No camera access', 'NotFoundError');
  const size = { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } };
  try {
    return await navigator.mediaDevices.getUserMedia({
      video: deviceId ? { ...size, deviceId: { exact: deviceId } } : size,
      audio: false,
    });
  } catch (err) {
    // The camera of last time is unplugged
    if (deviceId && problemOf(err) === 'missing') return openCamera('');
    throw err;
  }
}

function drawOutline(canvas: HTMLCanvasElement, video: HTMLVideoElement, hands: HandSighting[]) {
  if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  for (const hand of hands) drawHand(ctx, hand);
}

function drawHand(ctx: CanvasRenderingContext2D, hand: HandSighting) {
  const { canvas } = ctx;
  const at = (i: number) => [hand.outline[i].x * canvas.width, hand.outline[i].y * canvas.height] as const;
  const unit = canvas.width / 320;
  ctx.lineJoin = ctx.lineCap = 'round';
  for (const [color, width] of [['rgba(0, 0, 0, 0.55)', 4.5], ['#38bdf8', 2]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width * unit;
    ctx.beginPath();
    for (const line of LINES) line.forEach((p, i) => (i ? ctx.lineTo(...at(p)) : ctx.moveTo(...at(p))));
    ctx.stroke();
  }
  ctx.fillStyle = '#ffffff';
  for (let i = 0; i < hand.outline.length; i++) {
    ctx.beginPath();
    ctx.arc(...at(i), 2.2 * unit, 0, 2 * Math.PI);
    ctx.fill();
  }
}

/** Poses the fingers of the selected hands like the ones in front of the camera, until it is paused or closed. */
export const HandScanner: React.FC = () => {
  const { t } = useI18n();
  const hands = use3DStore((s) => s.mannequinHands);
  const objectId = use3DStore((s) => s.activeObjectId);
  const [startedOn] = useState(objectId);
  const [side, setSide] = useState<HandSide | 'both'>(() => use3DStore.getState().handScannerSide);
  const [agreed, setAgreed] = useState(() => readSetting(NOTICE_KEY) === '1');
  const [cameraId, setCameraId] = useState(() => readSetting(CAMERA_KEY));
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [isReady, setIsReady] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isSeen, setIsSeen] = useState(false);
  /** Seconds until it pauses by itself */
  const [countdown, setCountdown] = useState<number | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [place, setPlace] = useState({ x: 24, y: 96 });

  const videoRef = useRef<HTMLVideoElement>(null);
  const outlineRef = useRef<HTMLCanvasElement>(null);
  const trackerRef = useRef<HandTracker | null>(null);
  const lastHandsRef = useRef<HandSighting[]>([]);
  const sidesRef = useRef<HandSide[]>([]);
  /** Two hands were in the picture, see `matchHands` */
  const apartRef = useRef(false);
  const keepRef = useRef(false);
  const dragRef = useRef<{ x: number; y: number } | null>(null);

  const close = useCallback((keep: boolean) => {
    keepRef.current = keep;
    store3DActions.closeHandScanner();
  }, []);

  // Whatever closes the window, the hand goes back unless OK was pressed
  useEffect(() => () => scene3DBridge.finishHandScan?.(keepRef.current), []);

  // A hand that is no longer picked gets its own pose back
  useEffect(() => {
    if (!agreed) return;
    sidesRef.current = side === 'both' ? ['right', 'left'] : [side];
    apartRef.current = lastHandsRef.current.length > 1;
    if (!scene3DBridge.startHandScan?.(sidesRef.current)) {
      close(false);
      return;
    }
    scene3DBridge.poseScannedHands?.(matchHands(lastHandsRef.current, sidesRef.current, apartRef.current));
  }, [agreed, side, close]);

  useEffect(() => {
    if (objectId !== startedOn) close(false);
  }, [objectId, startedOn, close]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (isImeComposing(e) || e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close(false);
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [close]);

  // Camera and hand tracking
  useEffect(() => {
    const video = videoRef.current;
    if (!agreed || !video) return;
    let stream: MediaStream | null = null;
    let isOver = false;
    setIsReady(false);
    setProblem(null);

    const stop = () => stream?.getTracks().forEach((track) => track.stop());
    void (async () => {
      try {
        stream = await openCamera(cameraId);
        if (isOver) return stop();
        // Names of cameras are only given once one is in use
        setCameras((await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput'));
        stream.getVideoTracks()[0]?.addEventListener('ended', () => {
          if (!isOver) setProblem('busy');
        });
        video.srcObject = stream;
        await video.play();
        const tracker = trackerRef.current ?? (await createHandTracker());
        if (isOver) {
          if (tracker !== trackerRef.current) tracker.close();
          return stop();
        }
        trackerRef.current = tracker;
        setIsPaused(false);
        setIsReady(true);
      } catch (err) {
        stop();
        if (isOver) return;
        console.error('[HandScanner] Could not start:', err);
        setProblem(problemOf(err));
      }
    })();
    return () => {
      isOver = true;
      stop();
      video.srcObject = null;
    };
  }, [agreed, cameraId, attempt]);

  useEffect(
    () => () => {
      trackerRef.current?.close();
      trackerRef.current = null;
    },
    []
  );

  const isLive = isReady && !isPaused && !problem;
  useEffect(() => {
    const video = videoRef.current;
    if (!isLive || !video) return;
    void video.play().catch(() => {});
    apartRef.current = false;
    let request = 0;
    let lastTime = -1;
    let isBusy = false;
    let isOver = false;
    const look = async () => {
      // The camera is slower than the screen
      if (isBusy || video.readyState < 2 || video.currentTime === lastTime || !trackerRef.current) return;
      isBusy = true;
      lastTime = video.currentTime;
      try {
        const seen = await trackerRef.current.detect(video, sidesRef.current.length > 1 ? 2 : 1);
        if (isOver) return;
        if (seen.length) {
          lastHandsRef.current = seen;
          if (seen.length > 1) apartRef.current = true;
          scene3DBridge.poseScannedHands?.(matchHands(seen, sidesRef.current, apartRef.current));
        }
        setIsSeen(seen.length > 0);
        if (outlineRef.current) drawOutline(outlineRef.current, video, seen);
      } catch (err) {
        if (isOver) return;
        console.error('[HandScanner] Tracking stopped:', err);
        setProblem('failed');
      } finally {
        isBusy = false;
      }
    };
    const step = () => {
      request = requestAnimationFrame(step);
      void look();
    };
    request = requestAnimationFrame(step);
    return () => {
      isOver = true;
      cancelAnimationFrame(request);
      video.pause();
    };
  }, [isLive]);

  useEffect(() => {
    if (countdown === null) return;
    if (!isLive) {
      setCountdown(null);
      return;
    }
    const timer = setTimeout(() => {
      if (countdown > 1) setCountdown(countdown - 1);
      else setIsPaused(true);
    }, 1000);
    return () => clearTimeout(timer);
  }, [countdown, isLive]);

  const problemText: Record<Problem, string> = {
    denied: t('Ink Studio may not use the camera. Allow camera access for apps in the privacy settings of your system.'),
    missing: t('No camera found. Connect one and try again.'),
    busy: t('The camera does not answer. Another program may be using it.'),
    failed: t('The hand scanner could not start.'),
  };
  const button =
    'flex items-center justify-center gap-1 px-2 py-1 rounded-ui-sm border text-[11px] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-default';
  const idle = 'bg-ui-control border-ui-subtle text-ui-primary hover:bg-ui-control-hover';
  const accent = 'bg-ui-accent text-ui-accent-contrast border-transparent font-medium';
  const select = 'w-full min-w-0 px-1.5 py-1 rounded-ui-xs border border-ui-subtle bg-ui-input text-[11px] text-ui-primary';

  return (
    <div
      role="dialog"
      aria-label={t('Hand Scanner')}
      data-testid="hand-scanner"
      data-native-occluder="true"
      style={{ left: place.x, top: place.y, width: WIDTH }}
      className="fixed z-[60] bg-ui-panel border border-ui-default rounded-ui-lg shadow-ui-popover overflow-hidden text-ui-primary select-none"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        data-title-bar="true"
        className="h-8 pl-3 pr-1.5 bg-ui-header border-b border-ui-subtle flex items-center gap-1.5 cursor-move touch-none"
        onPointerDown={(e) => {
          if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = { x: e.clientX - place.x, y: e.clientY - place.y };
        }}
        onPointerMove={(e) => {
          const grip = dragRef.current;
          if (!grip) return;
          setPlace({
            x: Math.max(0, Math.min(window.innerWidth - WIDTH, e.clientX - grip.x)),
            y: Math.max(0, Math.min(window.innerHeight - 32, e.clientY - grip.y)),
          });
        }}
        onPointerUp={() => (dragRef.current = null)}
        onPointerCancel={() => (dragRef.current = null)}
      >
        <Camera className="w-3.5 h-3.5 text-ui-accent shrink-0" />
        <span className="flex-1 min-w-0 truncate text-xs font-semibold">{t('Hand Scanner')}</span>
        <button
          type="button"
          aria-label={t('Close')}
          onClick={() => close(false)}
          className="p-1 rounded-ui-sm text-ui-muted hover:text-ui-primary hover:bg-ui-control-hover transition-colors cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {!agreed ? (
        <div className="p-3 space-y-3">
          <p className="text-[11px] leading-relaxed text-ui-secondary">
            {t('The scanner turns on your camera, shows its picture here, and gives the 3D hand the pose of yours. The picture is processed on this computer. It is not saved or sent anywhere.')}
          </p>
          <div className="flex justify-end gap-1.5">
            <button type="button" onClick={() => close(false)} className={`${button} ${idle}`}>
              {t('Cancel')}
            </button>
            <button
              type="button"
              data-testid="hand-scanner-agree"
              onClick={() => {
                writeSetting(NOTICE_KEY, '1');
                setAgreed(true);
              }}
              className={`${button} ${accent}`}
            >
              {t('OK')}
            </button>
          </div>
        </div>
      ) : (
        <div className="p-2 space-y-2">
          <div className="relative aspect-[4/3] bg-black rounded-ui-sm overflow-hidden">
            {/* Like a mirror */}
            <div className="absolute inset-0 -scale-x-100">
              <video ref={videoRef} muted playsInline className="absolute inset-0 w-full h-full object-contain" />
              <canvas ref={outlineRef} className="absolute inset-0 w-full h-full object-contain" />
            </div>
            {countdown !== null && isLive && (
              <span className="absolute top-1.5 right-2 text-2xl font-semibold text-white tabular-nums [text-shadow:0_1px_4px_black]">
                {countdown}
              </span>
            )}
            {problem ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 bg-black/80 text-center">
                <p className="text-[11px] leading-snug text-white">{problemText[problem]}</p>
                <button type="button" onClick={() => setAttempt((n) => n + 1)} className={`${button} ${idle}`}>
                  {t('Try Again')}
                </button>
              </div>
            ) : !isReady ? (
              <div className="absolute inset-0 flex items-center justify-center">
                <Loader2 className="w-5 h-5 text-white animate-spin" />
              </div>
            ) : (
              isLive &&
              !isSeen && (
                <p className="absolute inset-x-0 bottom-0 px-2 py-1 bg-black/60 text-[10px] text-center text-white">
                  {side === 'both' ? t('Show one or both hands to the camera') : t('Show one hand to the camera')}
                </p>
              )
            )}
          </div>

          {cameras.length > 1 && (
            <select
              aria-label={t('Camera')}
              data-testid="hand-scanner-camera"
              value={cameras.some((c) => c.deviceId === cameraId) ? cameraId : cameras[0].deviceId}
              onChange={(e) => {
                writeSetting(CAMERA_KEY, e.target.value);
                setCameraId(e.target.value);
              }}
              className={select}
            >
              {cameras.map((c, i) => (
                <option key={c.deviceId} value={c.deviceId}>
                  {c.label || `${t('Camera')} ${i + 1}`}
                </option>
              ))}
            </select>
          )}
          {hands.length > 1 && (
            <select
              aria-label={t('Hand to pose')}
              data-testid="hand-scanner-side"
              value={side}
              onChange={(e) => setSide(e.target.value as HandSide | 'both')}
              className={select}
            >
              <option value="both">{t('Apply to Both Hands')}</option>
              <option value="right">{t('Apply to Right Hand')}</option>
              <option value="left">{t('Apply to Left Hand')}</option>
            </select>
          )}

          <div className="flex gap-1.5">
            <button
              type="button"
              data-testid="hand-scanner-pause"
              disabled={!isReady || Boolean(problem)}
              onClick={() => setIsPaused(!isPaused)}
              className={`${button} ${idle} flex-1`}
            >
              {isPaused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
              {isPaused ? t('Start') : t('Pause')}
            </button>
            {side === 'both' && (
              <button
                type="button"
                data-testid="hand-scanner-timer"
                title={t('Pause in {seconds} seconds, when both hands are busy', { seconds: DELAY_S })}
                aria-pressed={countdown !== null}
                disabled={!isLive}
                onClick={() => setCountdown(countdown === null ? DELAY_S : null)}
                className={`${button} ${countdown === null ? idle : accent}`}
              >
                <Clock className="w-3 h-3" />
              </button>
            )}
            <button type="button" onClick={() => close(false)} className={`${button} ${idle}`}>
              {t('Cancel')}
            </button>
            <button type="button" data-testid="hand-scanner-ok" onClick={() => close(true)} className={`${button} ${accent} px-3`}>
              {t('OK')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
