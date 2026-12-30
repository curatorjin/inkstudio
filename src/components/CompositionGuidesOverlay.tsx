import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react';
import {
  CAMERA_CHANGE_EVENT,
  CameraTransformState,
  CanvasNavigationHandle,
} from '../hooks/useCanvasNavigation';
import { selectCompositionGuides, useDocumentStore, useUiStore } from '../stores';
import { getCanvasToViewportMatrix } from '../utils/canvasUtils';
import { CanvasDimensions } from '../types/editor';
import { computeGoldenSpiral, goldenSpiralPath } from '../utils/compositionGuides';
import { getGridFractions } from './CanvasResizeOverlay';

export interface CompositionGuidesOverlayProps {
  dimensions: CanvasDimensions;
  livePan: { x: number; y: number };
  liveZoom: number;
  liveRotation: number;
  liveFlipX: boolean;
  liveFlipY: boolean;
  navigation?: CanvasNavigationHandle | null;
}

type GuideStrength = 'main' | 'construction';

interface GuideLayer {
  id: string;
  d: string;
  strength: GuideStrength;
}

/**
 * Line recipe of the crop guides of the canvas resize tool: a white line over a wider black one,
 * the pair faded as a whole. It is stronger than on the crop box, which only has to read while
 * the crop is being adjusted; construction lines stay behind the main ones.
 */
const GUIDE_OPACITY: Record<GuideStrength, number> = { main: 0.65, construction: 0.45 };

const GuidePath: React.FC<{ d: string; strength: GuideStrength; testId: string }> = ({
  d,
  strength,
  testId,
}) => (
  <g data-testid={testId} opacity={GUIDE_OPACITY[strength]} fill="none">
    <path d={d} stroke="rgba(0, 0, 0, 0.45)" strokeWidth={1.8} vectorEffect="non-scaling-stroke" />
    <path d={d} stroke="#ffffff" strokeWidth={0.9} vectorEffect="non-scaling-stroke" />
  </g>
);

/**
 * Non-destructive composition guide drawn in document space (`View > Composition Guides`).
 * Follows pan/zoom/rotate/flip without React re-renders via the shared camera subscription.
 */
export const CompositionGuidesOverlay: React.FC<CompositionGuidesOverlayProps> = React.memo(
  ({ dimensions, livePan, liveZoom, liveRotation, liveFlipX, liveFlipY, navigation }) => {
    const guides = useDocumentStore(selectCompositionGuides);
    // The canvas resize tool draws its own guides on the crop box; these would only overlap them.
    const isResizingCanvas = useUiStore((s) => s.isResizeCanvasModalOpen);
    const visible = guides.visible && !isResizingCanvas;
    const groupRef = useRef<SVGGElement>(null);
    const clipId = `composition-guides-clip-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const dimsRef = useRef(dimensions);
    dimsRef.current = dimensions;

    const applyCamera = useCallback((cam: CameraTransformState) => {
      const m = getCanvasToViewportMatrix(
        cam.pan,
        cam.zoom,
        cam.rotation,
        dimsRef.current,
        1,
        1,
        cam.flipX,
        cam.flipY
      );
      groupRef.current?.setAttribute('transform', `matrix(${m.a} ${m.b} ${m.c} ${m.d} ${m.e} ${m.f})`);
    }, []);

    useLayoutEffect(() => {
      if (!visible) return;
      applyCamera(
        navigation
          ? navigation.getCameraState()
          : { pan: livePan, zoom: liveZoom, rotation: liveRotation, flipX: liveFlipX, flipY: liveFlipY }
      );
    }, [
      visible,
      guides,
      dimensions.width,
      dimensions.height,
      navigation,
      livePan.x,
      livePan.y,
      liveZoom,
      liveRotation,
      liveFlipX,
      liveFlipY,
      applyCamera,
    ]);

    useEffect(() => {
      if (!visible) return;
      const cleanups: Array<() => void> = [];
      if (navigation && typeof navigation.subscribeCamera === 'function') {
        cleanups.push(navigation.subscribeCamera(applyCamera));
      }
      const handleCamera = (ev: Event) => {
        const detail = (ev as CustomEvent<CameraTransformState>).detail;
        if (detail) applyCamera(detail);
      };
      window.addEventListener(CAMERA_CHANGE_EVENT, handleCamera);
      cleanups.push(() => window.removeEventListener(CAMERA_CHANGE_EVENT, handleCamera));
      return () => {
        for (const fn of cleanups) fn();
      };
    }, [visible, navigation, applyCamera]);

    const layers = useMemo<GuideLayer[] | null>(() => {
      if (!visible) return null;
      const w = dimensions.width;
      const h = dimensions.height;
      const { type, spiral } = guides;
      if (type === 'spiral') {
        const golden = computeGoldenSpiral(w, h, spiral.corner, spiral.fit);
        return [
          {
            id: 'squares',
            strength: 'construction',
            d: golden.squares.map(([x1, y1, x2, y2]) => `M${x1} ${y1}L${x2} ${y2}`).join(''),
          },
          {
            id: 'spiral',
            strength: 'main',
            d: goldenSpiralPath(golden),
          },
        ];
      }
      const fractions = getGridFractions(type) ?? [];
      const xs = fractions.map((f) => w * f);
      const ys = fractions.map((f) => h * f);
      return [
        {
          id: type,
          strength: 'main',
          d:
            xs.map((x) => `M${x} 0V${h}`).join('') + ys.map((y) => `M0 ${y}H${w}`).join(''),
        },
      ];
    }, [guides, visible, dimensions.width, dimensions.height]);

    if (!layers) return null;

    return (
      <svg
        data-testid="composition-guides-overlay"
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-[24] w-full h-full overflow-hidden select-none"
      >
        <clipPath id={clipId}>
          <rect width={dimensions.width} height={dimensions.height} />
        </clipPath>
        {/* A spiral sized by one side of the canvas can run past the other one. */}
        <g ref={groupRef} clipPath={`url(#${clipId})`}>
          {layers.map(
            ({ id, d, strength }) =>
              d && (
                <GuidePath key={id} d={d} strength={strength} testId={`composition-guides-${id}`} />
              )
          )}
        </g>
      </svg>
    );
  }
);

CompositionGuidesOverlay.displayName = 'CompositionGuidesOverlay';
