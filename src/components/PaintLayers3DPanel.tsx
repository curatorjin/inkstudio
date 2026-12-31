import React, { useEffect, useRef, useState } from 'react';
import {
  Copy,
  Download,
  Eraser,
  Eye,
  EyeOff,
  Lock,
  Paintbrush,
  Plus,
  Spline,
  Trash2,
  Unlock,
} from '../icons';
import { isPaintingOnModels, scene3DBridge, store3DActions, use3DStore, useToolStore } from '../stores';
import { togglePaintOnModel } from '../utils/stage3D';
import { BLEND_MODES } from '../utils/canvasUtils';
import { DEFAULT_STRAND_STYLE as DEFAULTS } from '../utils/paint3D/strandStyle';
import { PAINT_SIZES, type PaintLayer, type PaintSize } from '../utils/paint3D/paintState';
import { FeatureSlider } from './FeatureSlider';
import { SavePreset3D } from './SavePreset3D';
import { IconButton, PrecisionNumberInput, SectionDisclosure, SegmentedControl, ToggleSwitch } from './ui';
import type { BlendMode } from '../types/editor';
import { isImeComposing, useI18n } from '../i18n';

const LAYER_BLEND_MODES = BLEND_MODES.filter((m) => m.value !== 'pass-through');
/** The fade-out angle on its slider: 0 is 30 degrees, 1 is no limit */
const ANGLES = [30, 90] as const;
const MAX_STRANDS = 24;
const ICON = 'w-3.5 h-3.5';
const SELECT =
  'h-6 min-w-0 px-1 rounded-ui-xs border border-ui-subtle bg-ui-input text-[11px] text-ui-primary outline-none cursor-pointer disabled:opacity-40';
const OPTION = 'bg-ui-elevated text-ui-primary';
const BUTTON =
  'flex items-center justify-center gap-1 py-1 px-1.5 rounded-ui-xs border border-ui-subtle bg-ui-input text-[10px] text-ui-secondary hover:text-ui-primary hover:bg-ui-control-hover transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-default';

const nothing = () => {};

/** Paint layers of the selected 3D model, and how strokes land on it. */
export const PaintLayers3DPanel: React.FC = () => {
  const { t, td } = useI18n();
  const modelId = use3DStore((s) => s.activeObjectId);
  const paint = use3DStore((s) => (s.activeObjectId ? s.paints[s.activeObjectId] : undefined));
  const isPainting = use3DStore((s) => s.isPainting3D);
  const isPreparing = use3DStore((s) => s.preparingPaintId !== null && s.preparingPaintId === s.activeObjectId);
  const settings = use3DStore((s) => s.paint3D);
  const isPaintTool = useToolStore((s) => isPaintingOnModels(s.tool, isPainting));
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);
  const [showStrands, setShowStrands] = useState(true);
  const [showOptions, setShowOptions] = useState(false);
  const [drag, setDrag] = useState<{ id: string; to: number } | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []);

  if (!modelId) return null;
  const bridge = scene3DBridge.paint;
  const layers = paint?.layers ?? [];
  const active = layers.find((l) => l.id === paint?.activeLayerId);
  const { strands } = settings;
  const setStrands = (patch: Partial<typeof strands>) =>
    store3DActions.updatePaint3D({ strands: { ...strands, ...patch } });
  const update = (layer: PaintLayer, patch: Partial<Pick<PaintLayer, 'name' | 'visible' | 'locked' | 'alphaLock' | 'opacity' | 'blendMode'>>, done = true) =>
    bridge?.updateLayer(modelId, layer.id, patch, done);

  const finishRename = () => {
    const layer = layers.find((l) => l.id === renaming?.id);
    const name = renaming?.text.trim();
    if (layer && name && name !== layer.name) update(layer, { name });
    setRenaming(null);
  };

  const startDrag = (e: React.PointerEvent, layer: PaintLayer) => {
    if (e.button !== 0) return;
    const startY = e.clientY;
    let to = layers.indexOf(layer);
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientY - startY) < 5) return;
      moved = true;
      const rows = [...(listRef.current?.children ?? [])];
      // Rows go from the top layer down
      const above = rows.filter((row) => {
        const { top, height } = row.getBoundingClientRect();
        return ev.clientY > top + height / 2 && (row as HTMLElement).dataset.layer !== layer.id;
      }).length;
      to = layers.length - 1 - above;
      setDrag({ id: layer.id, to });
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', drop);
      window.removeEventListener('pointercancel', end);
      stopDrag.current = null;
      setDrag(null);
    };
    const drop = () => {
      end();
      if (moved && to !== layers.indexOf(layer)) scene3DBridge.paint?.moveLayer(modelId, layer.id, to);
    };
    stopDrag.current = end;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', drop);
    window.addEventListener('pointercancel', end);
  };

  const shown = [...layers];
  if (drag) {
    const from = shown.findIndex((l) => l.id === drag.id);
    if (from >= 0) shown.splice(drag.to, 0, ...shown.splice(from, 1));
  }
  shown.reverse();

  const angle = (settings.angleLimit - ANGLES[0]) / (ANGLES[1] - ANGLES[0]);
  const strandSlider = (id: 'flatness' | 'taperStart' | 'taperEnd' | 'lift' | 'spread', label: string, ends?: [string, string]) => (
    <FeatureSlider
      id={`strand-${id}`}
      label={label}
      value={strands[id]}
      onChange={(value) => setStrands({ [id]: value })}
      onCommit={nothing}
      origin={DEFAULTS[id]}
      ends={ends}
    />
  );

  return (
    <div data-testid="paint-3d-panel" className="flex flex-col gap-1.5 pt-1.5 border-t border-ui-subtle text-[11px]">
      <button
        type="button"
        data-testid="paint-3d-toggle"
        aria-pressed={isPainting}
        onClick={togglePaintOnModel}
        title={t('Brushes and the eraser work on the 3D model instead of the canvas. Turn the view with the right mouse button, move it with the middle one, zoom with the wheel.')}
        className={`${BUTTON} ${isPaintTool ? '!bg-ui-accent !text-ui-accent-contrast border-transparent font-medium' : ''}`}
      >
        <Paintbrush className="w-3 h-3" />
        {isPreparing ? t('Preparing the model...') : t('Paint on Model')}
      </button>

      <SegmentedControl
        value={settings.volume ? 'strands' : 'texture'}
        options={[
          { value: 'texture', label: t('Surface'), title: t('Strokes are paint on the surface'), 'data-testid': 'paint-3d-surface' },
          { value: 'strands', label: t('3D Strokes'), title: t('Strokes get a volume of their own: hair, brows, cords, folds'), 'data-testid': 'paint-3d-volume' },
        ]}
        onChange={(kind) => {
          store3DActions.updatePaint3D({ volume: kind === 'strands' });
          const layer = [...layers].reverse().find((l) => l.kind === kind);
          if (layer && active?.kind !== kind) bridge?.selectLayer(modelId, layer.id);
        }}
      />
      <ToggleSwitch
        size="xs"
        label={t('Symmetry')}
        title={t('Paints the other side of the model too, in any pose')}
        checked={settings.symmetry}
        onChange={(symmetry) => store3DActions.updatePaint3D({ symmetry })}
        data-testid="paint-3d-symmetry"
      />
      <ToggleSwitch
        size="xs"
        label={t('Show Without Shading')}
        title={t('Shows the colors exactly as you picked them, without light and shadow')}
        checked={settings.unlit}
        onChange={(unlit) => store3DActions.updatePaint3D({ unlit })}
        data-testid="paint-3d-unlit"
      />

      <div className="flex items-center gap-0.5">
        <IconButton
          size="xs"
          onClick={() => bridge?.addLayer(modelId, 'texture')}
          title={t('New Paint Layer')}
          data-testid="paint-3d-add-texture"
          icon={<Plus className={ICON} />}
        />
        <IconButton
          size="xs"
          onClick={() => bridge?.addLayer(modelId, 'strands')}
          title={t('New 3D Strokes Layer')}
          data-testid="paint-3d-add-strands"
          icon={<Spline className={ICON} />}
        />
        <span className="flex-1" />
        <IconButton
          size="xs"
          disabled={!active}
          onClick={() => active && bridge?.duplicateLayer(modelId, active.id)}
          title={t('Duplicate')}
          icon={<Copy className={ICON} />}
        />
        <IconButton
          size="xs"
          disabled={!active || active.locked}
          onClick={() => active && bridge?.clearLayer(modelId, active.id)}
          title={t('Clear Layer')}
          data-testid="paint-3d-clear"
          icon={<Eraser className={ICON} />}
        />
        <IconButton
          size="xs"
          disabled={!active}
          onClick={() => active && bridge?.removeLayer(modelId, active.id)}
          title={t('Delete')}
          data-testid="paint-3d-delete"
          icon={<Trash2 className={ICON} />}
        />
      </div>

      {active && (
        <div className="flex flex-col gap-1">
          {active.kind === 'texture' && (
            <div className="flex flex-col gap-1">
              <select
                value={active.blendMode}
                aria-label={t('Blend Mode')}
                data-testid="paint-3d-blend"
                onChange={(e) => update(active, { blendMode: e.target.value as BlendMode })}
                className={`${SELECT} w-full`}
              >
                {LAYER_BLEND_MODES.map((m) => (
                  <option key={m.value} value={m.value} className={OPTION}>
                    {td(m.label)}
                  </option>
                ))}
              </select>
              <ToggleSwitch
                size="xs"
                label={t('Lock Transparent Pixels')}
                checked={active.alphaLock}
                onChange={(alphaLock) => update(active, { alphaLock })}
              />
            </div>
          )}
          <FeatureSlider
            id={`paint-opacity-${active.id}`}
            label={t('Opacity')}
            value={active.opacity}
            origin={1}
            onChange={(opacity) => update(active, { opacity }, false)}
            onCommit={() => scene3DBridge.commitHistoryNow?.()}
          />
        </div>
      )}

      <div ref={listRef} className="flex flex-col gap-0.5">
        {shown.map((layer) => (
          <div
            key={layer.id}
            data-layer={layer.id}
            data-testid={`paint-3d-layer-${layer.id}`}
            className={`flex items-center gap-0.5 px-0.5 py-0.5 rounded-ui-sm border ${
              layer.id === active?.id ? 'border-ui-accent bg-ui-accent-subtle' : 'border-transparent hover:bg-ui-control-hover'
            } ${layer.visible ? '' : 'opacity-60'}`}
          >
            <IconButton
              size="xs"
              onClick={() => update(layer, { visible: !layer.visible })}
              title={layer.visible ? t('Hide') : t('Show')}
              icon={layer.visible ? <Eye className={ICON} /> : <EyeOff className={ICON} />}
            />
            {renaming?.id === layer.id ? (
              <input
                autoFocus
                value={renaming.text}
                aria-label={t('Rename')}
                onFocus={(e) => e.target.select()}
                onChange={(e) => setRenaming({ id: layer.id, text: e.target.value })}
                onBlur={finishRename}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (isImeComposing(e)) return;
                  if (e.key === 'Enter') finishRename();
                  if (e.key === 'Escape') setRenaming(null);
                }}
                className="flex-1 min-w-0 px-1 py-0.5 rounded-ui-xs bg-ui-input border border-ui-focus text-[11px] outline-none"
              />
            ) : (
              <button
                type="button"
                onPointerDown={(e) => startDrag(e, layer)}
                onClick={() => bridge?.selectLayer(modelId, layer.id)}
                onDoubleClick={() => setRenaming({ id: layer.id, text: layer.name })}
                title={t('Click to select, double-click to rename, drag to reorder')}
                className="flex flex-1 min-w-0 items-center gap-1.5 py-0.5 text-left cursor-pointer touch-none"
              >
                {layer.kind === 'strands' ? <Spline className={`${ICON} shrink-0`} /> : <Paintbrush className={`${ICON} shrink-0`} />}
                <span className="truncate">{layer.name}</span>
              </button>
            )}
            <IconButton
              size="xs"
              onClick={() => update(layer, { locked: !layer.locked })}
              title={layer.locked ? t('Unlock') : t('Lock')}
              className={layer.locked ? '' : 'opacity-40'}
              icon={layer.locked ? <Lock className={ICON} /> : <Unlock className={ICON} />}
            />
          </div>
        ))}
      </div>
      {layers.length === 0 && (
        <p className="px-1 text-[10px] leading-relaxed text-ui-muted">
          {t('Nothing is painted yet. The first stroke makes a layer.')}
        </p>
      )}

      {settings.volume && (
        <SectionDisclosure title={t('3D Stroke Shape')} open={showStrands} onToggle={() => setShowStrands(!showStrands)}>
          <div className="flex flex-col gap-1.5">
            {strandSlider('flatness', t('Flatness'), [t('Tube'), t('Ribbon')])}
            {strandSlider('taperStart', t('Thin at the Start'))}
            {strandSlider('taperEnd', t('Thin at the End'))}
            {strandSlider('lift', t('Height Above the Surface'))}
            <label className="flex items-center justify-between gap-2 text-ui-secondary">
              {t('Strands per Stroke')}
              <PrecisionNumberInput
                value={strands.count}
                min={1}
                max={MAX_STRANDS}
                step={1}
                onChange={(count) => setStrands({ count: Math.round(count) })}
              />
            </label>
            {strands.count > 1 && strandSlider('spread', t('Spread'))}
            <SegmentedControl
              value={strands.attach}
              options={[
                { value: 'surface', label: t('Lies on the Body'), title: t('The whole stroke follows the surface: brows, seams, straps') },
                { value: 'root', label: t('Hangs from the Start'), title: t('Only the start follows the body: hair, tails, ribbons') },
              ]}
              onChange={(attach) => setStrands({ attach })}
            />
            <button
              type="button"
              disabled={active?.kind !== 'strands' || !active.strands || active.locked}
              onClick={() => active && bridge?.restyleStrands(modelId, active.id)}
              title={t('Gives all strokes of the selected layer this shape')}
              data-testid="paint-3d-restyle"
              className={BUTTON}
            >
              {t('Apply to Layer')}
            </button>
          </div>
        </SectionDisclosure>
      )}

      <SectionDisclosure title={t('Paint Settings')} open={showOptions} onToggle={() => setShowOptions(!showOptions)}>
        <div className="flex flex-col gap-1.5">
          <FeatureSlider
            id="paint-angle"
            label={t('Reach on Slanted Surfaces')}
            value={angle}
            origin={(85 - ANGLES[0]) / (ANGLES[1] - ANGLES[0])}
            onChange={(v) => store3DActions.updatePaint3D({ angleLimit: ANGLES[0] + v * (ANGLES[1] - ANGLES[0]) })}
            onCommit={nothing}
            ends={[t('Facing You'), t('All Visible')]}
          />
          <label className="flex items-center justify-between gap-2 text-ui-secondary">
            {t('Texture Size')}
            <select
              value={paint?.size ?? settings.size}
              data-testid="paint-3d-size"
              onChange={(e) => {
                const size = Number(e.target.value) as PaintSize;
                store3DActions.updatePaint3D({ size });
                if (paint) bridge?.setSize(modelId, size);
              }}
              className={SELECT}
            >
              {PAINT_SIZES.map((size) => (
                <option key={size} value={size} className={OPTION}>
                  {`${size} × ${size}`}
                </option>
              ))}
            </select>
          </label>
        </div>
      </SectionDisclosure>

      {layers.length > 0 && (
        <div className="flex flex-col gap-1">
          <SavePreset3D wholeModel />
          <div className="grid grid-cols-2 gap-1">
            <button type="button" className={BUTTON} onClick={() => void bridge?.exportTexture(modelId)} title={t('Saves the finished texture with all visible paint layers')}>
              <Download className="w-3 h-3" />
              {t('Texture (PNG)')}
            </button>
            <button type="button" className={BUTTON} onClick={() => void bridge?.exportModel(modelId)} title={t('Saves the painted model with its 3D strokes for other 3D programs')}>
              <Download className="w-3 h-3" />
              {t('Model (GLB)')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
