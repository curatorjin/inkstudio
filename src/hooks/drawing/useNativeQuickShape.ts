import React, { useEffect } from 'react';
import type { BrushSettings } from '../../types/editor';
import { useUiStore } from '../../stores';
import type { QuickShapePreviewState } from '../../utils/quickShapeEngine';
import {
  applyNativeQuickShape,
  flushNativeActiveStroke,
  setNativeQuickShapeEnabled,
  subscribeNativeCanvasActive,
  subscribeNativeQuickShape,
} from '../../utils/nativeEngineBridge';
import { QuickShapeStroke, listenQuickShapeKeys } from './quickShapeStroke';

interface UseNativeQuickShapeParams {
  zoomRef: React.MutableRefObject<number>;
  getBrushSettings: () => BrushSettings;
  onPreviewChangeRef?: React.MutableRefObject<
    ((preview: QuickShapePreviewState | null) => void) | undefined
  >;
}

/**
 * QuickShape for strokes painted by the native engine: it reports the hold, the shape is
 * recognized here, and the engine paints the stroke again along the points sent back.
 */
export function useNativeQuickShape({
  zoomRef,
  getBrushSettings,
  onPreviewChangeRef,
}: UseNativeQuickShapeParams): void {
  useEffect(() => {
    const isEnabled = () => useUiStore.getState().appSettings.quickShapeEnabled;
    let enabled = isEnabled();
    void setNativeQuickShapeEnabled(enabled);
    const unsubActive = subscribeNativeCanvasActive((active) => {
      if (active) void setNativeQuickShapeEnabled(isEnabled());
    });
    const unsubSettings = useUiStore.subscribe(() => {
      if (enabled === isEnabled()) return;
      enabled = isEnabled();
      void setNativeQuickShapeEnabled(enabled);
    });
    return () => {
      unsubActive();
      unsubSettings();
    };
  }, []);

  useEffect(() => {
    let id: number | null = null;
    let stroke: QuickShapeStroke | null = null;
    let stopKeys: (() => void) | null = null;

    const end = () => {
      stopKeys?.();
      stopKeys = null;
      if (stroke) onPreviewChangeRef?.current?.(null);
      stroke = null;
      id = null;
    };
    const send = () => {
      if (!stroke || id === null) return;
      void applyNativeQuickShape(id, stroke.points());
      onPreviewChangeRef?.current?.(stroke.preview());
    };

    const unsubscribe = subscribeNativeQuickShape((ev) => {
      const pen = { x: ev.x, y: ev.y, shiftKey: ev.shift, altKey: ev.alt };
      if (ev.phase === 'hold') {
        end();
        const size = getBrushSettings().size || 10;
        const points = (ev.points ?? []).map(([x, y], i) => ({
          x,
          y,
          pressure: 0.5,
          width: size,
          timestamp: i,
        }));
        stroke = QuickShapeStroke.recognize(points, pen, size, zoomRef.current || 1);
        if (!stroke) return;
        id = ev.id;
        stopKeys = listenQuickShapeKeys(
          (shiftKey, altKey) => {
            if (stroke?.setModifiers(shiftKey, altKey, zoomRef.current || 1)) send();
          },
          () => {
            end();
            void flushNativeActiveStroke(false);
          }
        );
        send();
      } else if (ev.id === id) {
        if (ev.phase === 'end') {
          end();
        } else {
          stroke?.drag(pen, zoomRef.current || 1);
          send();
        }
      }
    });
    return () => {
      unsubscribe();
      end();
    };
  }, [getBrushSettings, onPreviewChangeRef, zoomRef]);
}
