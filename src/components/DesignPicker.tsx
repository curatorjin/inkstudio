import React from 'react';
import { Eraser, Folder, Paintbrush, Palette } from '../icons';
import type { AppearanceConfig, DesignId, IconPackId } from '../types/appearance';
import { switchDesign } from '../utils/designs';
import { findFloatingPanelLocation, findPanelLocation } from '../utils/workspacePresets';
import { isSizeStripQuiet, useWorkspaceStore, workspaceStoreActions } from '../stores';
import { ToggleSwitch } from './ui';
import { useI18n } from '../i18n';

const DESIGNS: ReadonlyArray<{ id: DesignId; label: string; description: string }> = [
  { id: 'modern', label: 'Modern', description: 'Flat panels and thin line icons' },
  {
    id: 'old',
    label: 'Old',
    description: 'Raised buttons, title bars and color icons, like programs of the 2000s',
  },
  {
    id: 'simplified',
    label: 'Simplified',
    description: 'Larger text and rows, almost no borders, brush groups in a menu',
  },
];

const ICON_PACKS: ReadonlyArray<{ id: IconPackId; label: string }> = [
  { id: 'line', label: 'Line' },
  { id: 'solid', label: 'Solid' },
  { id: 'old', label: 'Old Color' },
  { id: 'old-gray', label: 'Old Gray' },
];

const SAMPLE_ICONS = [Paintbrush, Eraser, Folder, Palette];

interface DesignPickerProps {
  appearance: AppearanceConfig;
  onReplace: (next: AppearanceConfig) => void;
  showSizeStrip: boolean;
  onShowSizeStripChange: (show: boolean) => void;
  testIdPrefix: string;
}

/**
 * Parts of the workspace the simplified design does without. It leaves them as they are until the
 * user hides them here.
 */
const ExtraBars: React.FC<
  Pick<DesignPickerProps, 'showSizeStrip' | 'onShowSizeStripChange' | 'testIdPrefix'>
> = ({ showSizeStrip, onShowSizeStripChange, testIdPrefix }) => {
  const { t } = useI18n();
  const showStatusBar = useWorkspaceStore((s) => s.showStatusBar);
  const isStripQuiet = useWorkspaceStore(isSizeStripQuiet);
  const showSizeGrid = useWorkspaceStore((s) =>
    Boolean(findPanelLocation(s.layout, 'brush-size') || findFloatingPanelLocation(s.layout, 'brush-size'))
  );
  return (
    <div className="space-y-1 pt-0.5" data-testid={`${testIdPrefix}-extra-bars`}>
      <div className="text-[10.5px] text-ui-muted">{t('Show around the canvas')}</div>
      <ToggleSwitch
        size="xs"
        label={t('Status Bar')}
        checked={showStatusBar}
        onChange={(v) => workspaceStoreActions.setShowStatusBar(v)}
        data-testid={`${testIdPrefix}-show-status-bar`}
      />
      <ToggleSwitch
        size="xs"
        label={t('Size and opacity strip')}
        checked={showSizeStrip && !isStripQuiet}
        disabled={isStripQuiet}
        title={isStripQuiet ? t('Hidden by Quiet Panels') : undefined}
        onChange={onShowSizeStripChange}
        data-testid={`${testIdPrefix}-show-size-strip`}
      />
      <ToggleSwitch
        size="xs"
        label={t('Brush size grid')}
        checked={showSizeGrid}
        onChange={() => workspaceStoreActions.togglePanelVisibility('brush-size')}
        data-testid={`${testIdPrefix}-show-size-grid`}
      />
    </div>
  );
};

/** Picks the design of the whole interface and, apart from it, the icon pack. */
export const DesignPicker: React.FC<DesignPickerProps> = ({
  appearance,
  onReplace,
  showSizeStrip,
  onShowSizeStripChange,
  testIdPrefix,
}) => {
  const { t, tc } = useI18n();
  const cardClass = (active: boolean) =>
    `flex flex-col items-center gap-1 rounded-ui-sm border p-1.5 text-[10.5px] transition-colors cursor-pointer focus:outline-none focus-visible:border-ui-focus ${
      active
        ? 'border-ui-accent bg-ui-control-active text-ui-primary'
        : 'border-ui-subtle bg-ui-control text-ui-secondary hover:border-ui-default hover:text-ui-primary'
    }`;

  return (
    <div className="space-y-1.5" data-testid={`${testIdPrefix}-design-picker`}>
      <div className="text-[10.5px] text-ui-muted">{t('Design')}</div>
      <div role="radiogroup" aria-label={t('Design')} className="grid grid-cols-3 gap-1.5">
        {DESIGNS.map(({ id, label, description }) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={appearance.design === id}
            data-active={appearance.design === id}
            data-testid={`${testIdPrefix}-design-${id}`}
            title={t(description)}
            onClick={() => onReplace(switchDesign(appearance, id))}
            className={cardClass(appearance.design === id)}
          >
            <span aria-hidden="true" className={`ui-design-sample ui-design-sample-${id}`}>
              <span />
            </span>
            {tc('design', label)}
          </button>
        ))}
      </div>
      {appearance.design === 'simplified' && (
        <ExtraBars
          showSizeStrip={showSizeStrip}
          onShowSizeStripChange={onShowSizeStripChange}
          testIdPrefix={testIdPrefix}
        />
      )}
      <div className="text-[10.5px] text-ui-muted">{t('Icons')}</div>
      <div role="radiogroup" aria-label={t('Icons')} className="grid grid-cols-2 gap-1.5">
        {ICON_PACKS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={appearance.iconPack === id}
            data-active={appearance.iconPack === id}
            data-testid={`${testIdPrefix}-icons-${id}`}
            onClick={() => onReplace({ ...appearance, iconPack: id })}
            className={cardClass(appearance.iconPack === id)}
          >
            <span className="flex gap-1">
              {SAMPLE_ICONS.map((Icon, i) => (
                <Icon key={i} pack={id} className="w-4 h-4" />
              ))}
            </span>
            {tc('iconPack', label)}
          </button>
        ))}
      </div>
    </div>
  );
};
