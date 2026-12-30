import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CanvasColorMode } from '../types/editor';
import { enforceColorMode } from '../utils/colorUtils';
import {
  discColorToHex,
  hexToDiscColor,
  locateOnDisc,
  OklchDiscColor,
  paintDiscPixels,
  sampleDisc,
} from '../utils/oklchDisc';
import { oklchToHex } from '../utils/themeEngine';
import { acquireWorkspaceInteractionLock } from '../utils/workspacePointerGuard';
import { getEffectivePhysicalDpr } from '../utils/interfaceScale';
import { useI18n } from '../i18n';

export interface OklchDiscProps {
  color: string;
  onColorChange: (color: string, commit?: boolean) => void;
  colorMode?: CanvasColorMode;
  containerWidth?: number;
  containerHeight?: number;
}

/** Room right of the disc for the lightness bar and its arrow. */
const BAR_SPACE = 28;
const BAR_WIDTH = 14;
const BAR_STOPS = 16;
/** The disc is not drawn darker or lighter than this, or its hues could not be told apart. */
const MIN_SHOWN_LIGHTNESS = 0.25;
const MAX_SHOWN_LIGHTNESS = 0.96;
/** The disc is a smooth gradient, so it is painted at a limited size and scaled up. */
const MAX_PAINT_SIZE = 160;

type DiscPart = 'disc' | 'lightness';

/** Color picker with hue around, saturation outwards, and a bar of perceived lightness, like a Munsell chart. */
export const OklchDisc: React.FC<OklchDiscProps> = ({
  color,
  onColorChange,
  colorMode = 'color',
  containerWidth = 180,
  containerHeight,
}) => {
  const { t } = useI18n();
  const [picked, setPicked] = useState<OklchDiscColor>(() => hexToDiscColor(color));
  const pickedRef = useRef(picked);
  /** The color that `picked` stands for. Reading our own color back would lose hue and precision. */
  const knownColorRef = useRef(color.toLowerCase());
  const dragRef = useRef<{ part: DiscPart; pointerId: number; release: () => void } | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const discCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const markerCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (dragRef.current || color.toLowerCase() === knownColorRef.current) return;
    knownColorRef.current = color.toLowerCase();
    pickedRef.current = hexToDiscColor(color, pickedRef.current);
    setPicked(pickedRef.current);
  }, [color, picked]);

  useEffect(
    () => () => {
      dragRef.current?.release();
      dragRef.current = null;
    },
    []
  );

  const [measured, setMeasured] = useState({ width: containerWidth, height: containerHeight || 150 });
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) setMeasured({ width: Math.round(width), height: Math.round(height) });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const size = Math.min(
    200,
    Math.max(72, measured.width - 12 - BAR_SPACE),
    Math.max(72, measured.height - 8)
  );
  const width = size + BAR_SPACE;
  const center = size / 2;
  const radius = center - 4;
  const barX = size + 10;
  const barTop = center - radius;
  const barHeight = radius * 2;
  const dpr = getEffectivePhysicalDpr();

  const shownLightness = Math.min(MAX_SHOWN_LIGHTNESS, Math.max(MIN_SHOWN_LIGHTNESS, picked.l));
  const paintSize = Math.min(MAX_PAINT_SIZE, Math.max(1, Math.round(radius * 2 * dpr)));
  const paintCanvas = useMemo(
    () => (typeof document === 'undefined' ? null : document.createElement('canvas')),
    []
  );

  // The disc and the bar change only with the lightness and the size
  useEffect(() => {
    const ctx = prepareCanvas(discCanvasRef.current, width, size, dpr);
    const paintCtx = paintCanvas?.getContext?.('2d');
    if (!ctx || !paintCanvas || !paintCtx) return;

    paintCanvas.width = paintSize;
    paintCanvas.height = paintSize;
    const image = paintCtx.createImageData(paintSize, paintSize);
    paintDiscPixels(image.data, paintSize, shownLightness);
    paintCtx.putImageData(image, 0, 0);

    ctx.save();
    ctx.beginPath();
    ctx.arc(center, center, radius, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(paintCanvas, center - radius, center - radius, radius * 2, radius * 2);
    ctx.restore();

    const bar = ctx.createLinearGradient(0, barTop, 0, barTop + barHeight);
    for (let i = 0; i <= BAR_STOPS; i += 1) {
      bar.addColorStop(i / BAR_STOPS, oklchToHex(1 - i / BAR_STOPS, 0, 0));
    }
    ctx.fillStyle = bar;
    ctx.fillRect(barX, barTop, BAR_WIDTH, barHeight);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.lineWidth = 1;
    ctx.strokeRect(barX - 0.5, barTop - 0.5, BAR_WIDTH + 1, barHeight + 1);
  }, [paintCanvas, paintSize, shownLightness, width, size, dpr, center, radius, barX, barTop, barHeight]);

  useEffect(() => {
    const ctx = prepareCanvas(markerCanvasRef.current, width, size, dpr);
    if (!ctx) return;

    const spot = locateOnDisc(picked.h, picked.s, radius);
    ctx.beginPath();
    ctx.arc(center + spot.x, center + spot.y, 5, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.75)';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const arrowY = barTop + (1 - picked.l) * barHeight;
    ctx.beginPath();
    ctx.moveTo(barX - 2, arrowY);
    ctx.lineTo(barX - 8, arrowY - 4);
    ctx.lineTo(barX - 8, arrowY + 4);
    ctx.closePath();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.75)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  }, [picked, width, size, dpr, center, radius, barX, barTop, barHeight]);

  const emit = useCallback(
    (commit: boolean) => {
      const hex = enforceColorMode(discColorToHex(pickedRef.current), colorMode);
      knownColorRef.current = hex.toLowerCase();
      onColorChange(hex, commit);
    },
    [colorMode, onColorChange]
  );

  const pickAt = (part: DiscPart, x: number, y: number, snapHue: boolean) => {
    const current = pickedRef.current;
    pickedRef.current =
      part === 'lightness'
        ? { ...current, l: Math.min(1, Math.max(0, 1 - (y - barTop) / barHeight)) }
        : { ...current, ...sampleDisc(x - center, y - center, radius, current.h, snapHue) };
    setPicked(pickedRef.current);
    emit(false);
  };

  const pointIn = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || dragRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const { x, y } = pointIn(e);
    const onDisc = Math.hypot(x - center, y - center) <= radius + 6;
    const part: DiscPart | null = x >= barX - 8 ? 'lightness' : onDisc ? 'disc' : null;
    if (!part) return;
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Synthetic events have no pointer to capture
    }
    const release = acquireWorkspaceInteractionLock(`oklch-disc-${part}-drag`);
    dragRef.current = { part, pointerId: e.pointerId, release };
    pickAt(part, x, y, e.shiftKey);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const { x, y } = pointIn(e);
    pickAt(drag.part, x, y, e.shiftKey);
  };

  const finishDrag = (e: React.PointerEvent<HTMLCanvasElement>, commit: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    drag.release();
    if (commit) emit(true);
  };

  return (
    <div
      ref={containerRef}
      data-testid="oklch-disc"
      className="relative flex-1 min-h-0 w-full h-full flex items-center justify-center select-none"
    >
      <div className="relative" style={{ width, height: size }}>
        <canvas
          ref={discCanvasRef}
          aria-hidden="true"
          style={{ width, height: size }}
          className="pointer-events-none absolute inset-0 block"
        />
        <canvas
          ref={markerCanvasRef}
          data-testid="oklch-disc-canvas"
          role="img"
          aria-label={t('OKLCH Disc (Munsell-style)')}
          style={{ width, height: size }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => finishDrag(e, true)}
          onPointerCancel={(e) => finishDrag(e, false)}
          onLostPointerCapture={(e) => finishDrag(e, false)}
          className="relative block cursor-crosshair touch-none"
        />
      </div>
    </div>
  );
};

/** Sizes the canvas when needed and returns its cleared context in CSS pixels. */
function prepareCanvas(canvas: HTMLCanvasElement | null, width: number, height: number, dpr: number) {
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx) return null;
  const pixelWidth = Math.max(1, Math.round(width * dpr));
  const pixelHeight = Math.max(1, Math.round(height * dpr));
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return ctx;
}
