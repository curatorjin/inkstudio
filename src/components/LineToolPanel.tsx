import React from 'react';
import { useI18n } from '../i18n';
import { useLineEditControls } from '../hooks/useLineEditControls';
import { toolStoreActions, useToolStore } from '../stores';
import { LINE_TOOL_MODE_OPTIONS, TOOL_SLIDERS, VECTOR_ERASER_OPTIONS } from '../utils/toolParams';
import type { VectorEraserMode } from '../utils/vectorEngine';
import { ScrubSlider, SegmentedControl } from './ui';

const buttonClass =
  'w-full px-1.5 py-1 rounded-ui-sm bg-ui-input border border-ui-subtle text-[10px] text-ui-secondary transition-colors enabled:hover:bg-ui-control-hover enabled:hover:text-ui-primary enabled:cursor-pointer disabled:opacity-50';

const MODE_HINTS = {
  points: 'Click a line to select it, drag its points or the line itself. Double-click adds a point.',
  bend: 'Drag across lines to push them into shape.',
  thickness: 'Paint over lines to make them thicker. Hold Alt for thinner.',
  opacity: 'Paint over lines to make them more opaque. Hold Alt for more transparent.',
  smooth: 'Paint over lines to smooth them.',
} as const;

/** Tool Property panel of the Edit Lines tool. */
export const LineToolPanel: React.FC = () => {
  const { t } = useI18n();
  const settings = useToolStore((s) => s.lineToolSettings);
  const lines = useLineEditControls();
  const { mode, size, strength, isLess } = settings;
  const hasDirection = mode === 'thickness' || mode === 'opacity';

  return (
    <div className="p-2 space-y-3 overflow-y-auto flex-1" data-testid="line-tool-panel">
      <div className="px-0.5 text-[11px] font-medium text-ui-primary">{t('Edit Lines')}</div>
      <div className="space-y-0.5">
        {LINE_TOOL_MODE_OPTIONS.map((m) => (
          <button
            key={m.value}
            type="button"
            aria-pressed={mode === m.value}
            onClick={() => toolStoreActions.updateLineToolSettings({ mode: m.value })}
            className={`w-full px-2 py-1 rounded-ui-sm text-left text-[11px] transition-colors cursor-pointer ${
              mode === m.value
                ? 'bg-ui-control-active text-ui-primary font-medium'
                : 'text-ui-secondary hover:text-ui-primary hover:bg-ui-control-hover'
            }`}
          >
            {t(m.label)}
          </button>
        ))}
      </div>
      <p className="px-0.5 text-[10px] leading-snug text-ui-muted">{t(MODE_HINTS[mode])}</p>

      {mode !== 'points' && (
        <ScrubSlider
          label={t('Size')}
          {...TOOL_SLIDERS.lineToolSize}
          value={size}
          onChange={(v) => toolStoreActions.updateLineToolSettings({ size: v })}
        />
      )}
      {mode !== 'points' && mode !== 'bend' && (
        <ScrubSlider
          label={t('Strength')}
          {...TOOL_SLIDERS.lineToolStrength}
          value={strength}
          onChange={(v) => toolStoreActions.updateLineToolSettings({ strength: v })}
        />
      )}
      {hasDirection && (
        <SegmentedControl<'more' | 'less'>
          size="xs"
          fullWidth
          aria-label={t('Direction')}
          value={isLess ? 'less' : 'more'}
          onChange={(v) => toolStoreActions.updateLineToolSettings({ isLess: v === 'less' })}
          options={
            mode === 'thickness'
              ? [
                  { value: 'more', label: t('Thicker') },
                  { value: 'less', label: t('Thinner') },
                ]
              : [
                  { value: 'more', label: t('Stronger') },
                  { value: 'less', label: t('Fainter') },
                ]
          }
        />
      )}

      <div className="space-y-2 pt-2 border-t border-ui-subtle">
        <div className="px-0.5 text-[10.5px] text-ui-muted">
          {lines.count > 0
            ? t('Selected lines: {count}', { count: lines.count })
            : t('No lines selected. The brushes change every line they touch.')}
        </div>
        {lines.count > 0 && (
          <>
            <ScrubSlider
              label={t('Thickness')}
              {...TOOL_SLIDERS.lineThickness}
              value={lines.thickness}
              onChange={lines.setThickness}
            />
            <ScrubSlider
              label={t('Opacity')}
              {...TOOL_SLIDERS.lineOpacity}
              value={lines.opacity}
              onChange={lines.setOpacity}
            />
            <div className="grid grid-cols-2 gap-1">
              <button type="button" className={buttonClass} onClick={lines.smooth}>
                {t('Smooth')}
              </button>
              <button
                type="button"
                className={buttonClass}
                title={t('Removes points the line looks the same without')}
                onClick={lines.simplify}
              >
                {t('Simplify')}
              </button>
              <button type="button" className={buttonClass} onClick={lines.useColor}>
                {t('Use Current Color')}
              </button>
              <button type="button" className={buttonClass} onClick={lines.useBrush}>
                {t('Use Current Brush')}
              </button>
              <button
                type="button"
                className={buttonClass}
                disabled={lines.pointCount === 0}
                title={t('Switches the selected points between a corner and a curve')}
                onClick={lines.toggleCorners}
              >
                {t('Corner / Curve')}
              </button>
              <button type="button" className={buttonClass} onClick={lines.remove}>
                {lines.pointCount > 0 ? t('Delete Points') : t('Delete Lines')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

/** What the eraser takes from a line; shown while a vector layer is active. */
export const VectorEraserOption: React.FC = () => {
  const { t } = useI18n();
  const mode = useToolStore((s) => s.vectorEraserMode);
  return (
    <div className="space-y-1" data-testid="vector-eraser-option">
      <span className="text-[10.5px] text-ui-muted">{t('On Vector Layers, Erase')}</span>
      <SegmentedControl<VectorEraserMode>
        size="xs"
        fullWidth
        wrap
        aria-label={t('On Vector Layers, Erase')}
        value={mode}
        onChange={toolStoreActions.setVectorEraserMode}
        options={VECTOR_ERASER_OPTIONS.map((o) => ({ value: o.value, label: t(o.label) }))}
      />
    </div>
  );
};
