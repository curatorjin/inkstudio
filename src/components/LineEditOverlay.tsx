import React, { useMemo } from 'react';
import type { CanvasDimensions, VectorStroke } from '../types/editor';
import { useToolStore } from '../stores';
import { useLineSelectionStore } from '../stores/useLineSelectionStore';
import { lineSegments } from '../utils/vectorEngine';

const ACCENT = '#38bdf8';

function pathOf(line: VectorStroke): string {
  const segments = lineSegments(line);
  if (segments.length === 0) return '';
  const n = (v: number) => Math.round(v * 100) / 100;
  const start = `M${n(segments[0].p0.x)} ${n(segments[0].p0.y)}`;
  return segments.reduce(
    (d, { c1, c2, p3 }) => `${d}C${n(c1.x)} ${n(c1.y)} ${n(c2.x)} ${n(c2.y)} ${n(p3.x)} ${n(p3.y)}`,
    start
  );
}

const LinePath: React.FC<{ line: VectorStroke; width: number; faint?: boolean }> = React.memo(
  ({ line, width, faint }) => {
    const d = useMemo(() => pathOf(line), [line]);
    return <path d={d} fill="none" stroke={ACCENT} strokeOpacity={faint ? 0.55 : 1} strokeWidth={width} />;
  }
);
LinePath.displayName = 'LinePath';

/** Selected lines with their points, the selection box and the brush of the Edit Lines tool. */
export const LineEditOverlay: React.FC<{ dimensions: CanvasDimensions; zoom: number }> = ({ dimensions, zoom }) => {
  const { mode, size } = useToolStore((s) => s.lineToolSettings);
  const { lines, selected, knots, hoverId, cursor, box } = useLineSelectionStore();
  const px = 1 / Math.max(0.05, zoom);
  const isPoints = mode === 'points';
  const chosen = lines.filter((l) => selected.includes(l.id));
  const hovered = isPoints && hoverId && !selected.includes(hoverId) ? lines.find((l) => l.id === hoverId) : null;

  return (
    <svg
      data-testid="line-edit-overlay"
      className="absolute inset-0 w-full h-full pointer-events-none z-35 overflow-visible"
      viewBox={`0 0 ${dimensions.width} ${dimensions.height}`}
    >
      {hovered && <LinePath line={hovered} width={1.5 * px} faint />}
      {chosen.map((line, i) => (
        <LinePath key={`${line.id}-${i}`} line={line} width={1.35 * px} />
      ))}
      {isPoints &&
        chosen.map((line, i) =>
          line.knots.map((k, index) => {
            const isOn = knots[line.id]?.includes(index);
            const r = (isOn ? 4 : 3) * px;
            const props = {
              fill: isOn ? ACCENT : '#ffffff',
              stroke: isOn ? '#ffffff' : ACCENT,
              strokeWidth: 1.2 * px,
            };
            const key = `${line.id}-${i}-${index}`;
            return k.corner || k.handleType === 'corner' ? (
              <rect key={key} x={k.x - r} y={k.y - r} width={2 * r} height={2 * r} {...props} />
            ) : (
              <circle key={key} cx={k.x} cy={k.y} r={r} {...props} />
            );
          })
        )}
      {box && (
        <rect
          x={box.minX}
          y={box.minY}
          width={box.maxX - box.minX}
          height={box.maxY - box.minY}
          fill={ACCENT}
          fillOpacity={0.1}
          stroke={ACCENT}
          strokeWidth={px}
          strokeDasharray={`${4 * px} ${3 * px}`}
        />
      )}
      {!isPoints && cursor && (
        <>
          <circle cx={cursor.x} cy={cursor.y} r={size / 2} fill="none" stroke="#000000" strokeOpacity={0.6} strokeWidth={2 * px} />
          <circle cx={cursor.x} cy={cursor.y} r={size / 2} fill="none" stroke="#ffffff" strokeWidth={px} />
        </>
      )}
    </svg>
  );
};
