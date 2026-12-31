import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  X,
} from '../../icons';
import { BrushPresetId, BrushSettings } from '../../types/editor';
import {
  DEFAULT_QUICK_PALETTE_CONFIG,
  QuickPaletteConfig,
} from '../../types/settings';
import { COMMAND_CATALOG, CommandActionId } from '../../types/workspace';
import {
  selectActiveSubToolPresetId,
  toolStoreActions,
  uiStoreActions,
  useSubToolGroupStore,
  useToolStore,
  useUiStore,
  useWorkspaceStore,
} from '../../stores';
import {
  WorkspaceCommandHandlers,
  executeWorkspaceCommand,
  isCommandActive,
  isCommandDisabled,
  renderCommandIcon,
} from '../CommandBar';
import { BrushTipThumbnail } from '../QuickBrushPanel';
import { getCachedCustomBrushes } from '../../utils/brushStorage';
import { migrateLegacyPresetId } from '../../utils/brushPresetManager';
import { activateQuickBrush, resolveQuickBrush } from '../../utils/quickBrushUtils';
import { getEffectiveBrushGroupId, getOrderedSubToolIdsForTab } from '../../utils/subToolGroups';
import { resolveAppearanceTokens } from '../../utils/themeEngine';
import { notifyOccludersDirty } from '../focus/focusHudUtils';
import { useI18n } from '../../i18n';
import { useLengthFormat } from '../../utils/lengthUnit';

const MAX_QUICK_PALETTE_COLORS = 18;
const MAX_QUICK_PALETTE_ACTIONS = 12;
const EDGE_MARGIN = 8;

const QuickPaletteBrushes: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { td } = useI18n();
  const pinnedIds = useWorkspaceStore((s) => s.quickBrushPanel.brushIds);
  const activePresetId = useToolStore(selectActiveSubToolPresetId);
  const appearance = useUiStore((s) => s.appSettings.appearance);
  const isLightScheme = useMemo(
    () => resolveAppearanceTokens(appearance).colorScheme === 'light',
    [appearance]
  );
  const customBrushes = getCachedCustomBrushes();
  const groups = useSubToolGroupStore((s) => s.groups);
  const groupOverrides = useSubToolGroupStore((s) => s.brushGroupOverrides);
  const groupOrders = useSubToolGroupStore((s) => s.builtinGroupOrders);
  const activeId = migrateLegacyPresetId(activePresetId);
  const brushes = useMemo(() => {
    const resolve = (ids: readonly BrushPresetId[]) =>
      ids.flatMap((id) => resolveQuickBrush(id, customBrushes) ?? []);
    const pinned = resolve(pinnedIds);
    if (pinned.length > 0) return pinned;
    // Nothing pinned yet: the group of the current brush
    const groupId = getEffectiveBrushGroupId(activeId, groups, groupOverrides, customBrushes);
    return resolve(
      getOrderedSubToolIdsForTab(groupId, groups, customBrushes, groupOverrides, groupOrders)
    );
  }, [pinnedIds, customBrushes, activeId, groups, groupOverrides, groupOrders]);

  if (brushes.length === 0) return null;
  return (
    <div
      data-testid="quick-palette-brushes"
      className="grid grid-cols-5 gap-1 max-h-[108px] overflow-y-auto overscroll-contain"
    >
      {brushes.map((brush) => {
        const name = brush.isCustom ? brush.name : td(brush.name);
        return (
          <button
            key={brush.id}
            type="button"
            data-testid={`quick-palette-brush-${brush.id}`}
            onClick={() => {
              void activateQuickBrush(brush, customBrushes);
              onClose();
            }}
            title={name}
            aria-label={name}
            className={`h-8 rounded-ui-xs border flex items-center justify-center overflow-hidden cursor-pointer ${
              brush.id === activeId
                ? 'bg-ui-accent-subtle border-ui-accent-border'
                : 'bg-ui-control border-ui-subtle hover:bg-ui-control-hover'
            }`}
          >
            <BrushTipThumbnail brush={brush} size={22} isLightScheme={isLightScheme} />
          </button>
        );
      })}
    </div>
  );
};

export interface QuickPaletteEditorProps {
  config: QuickPaletteConfig;
  onChange: (patch: Partial<QuickPaletteConfig>) => void;
  onReset: () => void;
  compact?: boolean;
}

export const QuickPaletteEditor: React.FC<QuickPaletteEditorProps> = ({
  config,
  onChange,
  onReset,
  compact = false,
}) => {
  const { t, td } = useI18n();
  const primaryColor = useToolStore((s) => s.pickedPrimaryColor);
  const [draftColor, setDraftColor] = useState<string>(primaryColor || '#3b82f6');

  const catalogById = useMemo(
    () => new Map(COMMAND_CATALOG.map((entry) => [entry.id, entry])),
    []
  );

  const availableToAdd = useMemo(
    () => COMMAND_CATALOG.filter((entry) => !config.actionIds.includes(entry.id)),
    [config.actionIds]
  );

  const addColor = (hex: string) => {
    const clean = hex.trim().toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(clean)) return;
    if (config.customColors.includes(clean) || config.customColors.length >= MAX_QUICK_PALETTE_COLORS) {
      return;
    }
    onChange({
      colorMode: 'custom',
      customColors: [...config.customColors, clean],
    });
  };

  const removeColor = (hex: string) => {
    onChange({
      customColors: config.customColors.filter((c) => c !== hex),
    });
  };

  const addAction = (id: CommandActionId) => {
    if (config.actionIds.includes(id) || config.actionIds.length >= MAX_QUICK_PALETTE_ACTIONS) {
      return;
    }
    onChange({
      actionIds: [...config.actionIds, id],
    });
  };

  const removeAction = (id: CommandActionId) => {
    onChange({
      actionIds: config.actionIds.filter((a) => a !== id),
    });
  };

  const moveAction = (id: CommandActionId, delta: -1 | 1) => {
    const idx = config.actionIds.indexOf(id);
    if (idx < 0) return;
    const target = idx + delta;
    if (target < 0 || target >= config.actionIds.length) return;
    const next = [...config.actionIds];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    onChange({ actionIds: next });
  };

  return (
    <div
      data-testid="quick-palette-editor"
      className={compact ? 'space-y-2 text-[11px]' : 'space-y-3 text-xs'}
    >
      <label className="flex items-center gap-1.5 cursor-pointer text-ui-primary">
        <input
          type="checkbox"
          data-testid="quick-palette-toggle-brushes"
          checked={config.showBrushes}
          onChange={(e) => onChange({ showBrushes: e.target.checked })}
        />
        <span>{t('Brushes')}</span>
      </label>

      {/* Colors Section */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-1.5 cursor-pointer text-ui-primary">
            <input
              type="checkbox"
              data-testid="quick-palette-toggle-colors"
              checked={config.showColors}
              onChange={(e) => onChange({ showColors: e.target.checked })}
            />
            <span>{t('Colors')}</span>
          </label>
          {config.showColors && (
            <div className="flex items-center gap-0.5 bg-ui-input p-0.5 rounded-ui-xs border border-ui-subtle">
              <button
                type="button"
                data-testid="quick-palette-mode-recent"
                onClick={() => onChange({ colorMode: 'recent' })}
                className={`px-1.5 py-0.5 rounded-ui-xs text-[10px] cursor-pointer transition-colors ${
                  config.colorMode === 'recent'
                    ? 'bg-ui-control-active text-ui-primary font-medium'
                    : 'text-ui-muted hover:text-ui-primary'
                }`}
              >
                {t('Recent')}
              </button>
              <button
                type="button"
                data-testid="quick-palette-mode-custom"
                onClick={() => onChange({ colorMode: 'custom' })}
                className={`px-1.5 py-0.5 rounded-ui-xs text-[10px] cursor-pointer transition-colors ${
                  config.colorMode === 'custom'
                    ? 'bg-ui-control-active text-ui-primary font-medium'
                    : 'text-ui-muted hover:text-ui-primary'
                }`}
              >
                {t('Custom')}
              </button>
            </div>
          )}
        </div>

        {config.showColors && config.colorMode === 'custom' && (
          <div className="space-y-1.5 p-1.5 rounded-ui-xs bg-ui-input/70 border border-ui-subtle">
            <div className="flex flex-wrap gap-1">
              {config.customColors.map((hex) => (
                <div key={hex} className="relative group">
                  <span
                    className="block w-5 h-5 rounded-ui-xs border border-ui-default"
                    style={{ backgroundColor: hex }}
                    title={hex.toUpperCase()}
                  />
                  <button
                    type="button"
                    data-testid={`quick-palette-remove-color-${hex}`}
                    onClick={() => removeColor(hex)}
                    title={t('Remove')}
                    aria-label={t('Remove')}
                    className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-ui-elevated border border-ui-default text-ui-muted hover:text-ui-danger flex items-center justify-center cursor-pointer"
                  >
                    <X className="w-2 h-2" />
                  </button>
                </div>
              ))}
              {config.customColors.length === 0 && (
                <span className="text-[10px] text-ui-muted py-0.5">
                  {t('Add colors below')}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1">
              <input
                type="color"
                data-testid="quick-palette-add-color-input"
                aria-label={t('Pick Color')}
                value={draftColor}
                onChange={(e) => setDraftColor(e.target.value)}
                className="w-6 h-5 p-0 rounded-ui-xs border border-ui-default bg-transparent cursor-pointer shrink-0"
              />
              <button
                type="button"
                data-testid="quick-palette-add-color-btn"
                disabled={config.customColors.length >= MAX_QUICK_PALETTE_COLORS}
                onClick={() => addColor(draftColor)}
                className="h-5 px-1.5 rounded-ui-xs bg-ui-control hover:bg-ui-control-hover border border-ui-subtle text-[10px] text-ui-primary flex items-center gap-0.5 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
              >
                <Plus className="w-2.5 h-2.5" />
                <span>{t('Add')}</span>
              </button>
              <button
                type="button"
                data-testid="quick-palette-add-current-color-btn"
                disabled={config.customColors.length >= MAX_QUICK_PALETTE_COLORS}
                onClick={() => addColor(primaryColor)}
                title={t('Pin Primary Color ({color})', { color: primaryColor })}
                className="h-5 px-1.5 rounded-ui-xs bg-ui-control hover:bg-ui-control-hover border border-ui-subtle text-[10px] text-ui-secondary hover:text-ui-primary flex items-center gap-1 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ml-auto"
              >
                <span
                  className="w-2.5 h-2.5 rounded-ui-xs border border-ui-default shrink-0"
                  style={{ backgroundColor: primaryColor }}
                />
                <span>{t('Current')}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Sliders Section */}
      <div className="flex items-center gap-3 pt-1 border-t border-ui-subtle">
        <label className="flex items-center gap-1.5 cursor-pointer text-ui-primary">
          <input
            type="checkbox"
            data-testid="quick-palette-toggle-size"
            checked={config.showSizeSlider}
            onChange={(e) => onChange({ showSizeSlider: e.target.checked })}
          />
          <span>{t('Size')}</span>
        </label>
        <label className="flex items-center gap-1.5 cursor-pointer text-ui-primary">
          <input
            type="checkbox"
            data-testid="quick-palette-toggle-opacity"
            checked={config.showOpacitySlider}
            onChange={(e) => onChange({ showOpacitySlider: e.target.checked })}
          />
          <span>{t('Opacity')}</span>
        </label>
      </div>

      {/* Quick Actions List */}
      <div className="space-y-1.5 pt-1 border-t border-ui-subtle">
        <div className="flex items-center justify-between text-[10px] text-ui-muted">
          <span>{t('Quick Actions')}</span>
          <span className="font-ui-mono tabular-nums">
            {config.actionIds.length}/{MAX_QUICK_PALETTE_ACTIONS}
          </span>
        </div>

        <div className="space-y-0.5 max-h-28 overflow-y-auto overscroll-contain pr-0.5">
          {config.actionIds.map((actionId, idx) => {
            const entry = catalogById.get(actionId);
            if (!entry) return null;
            return (
              <div
                key={actionId}
                data-testid={`quick-palette-pinned-${actionId}`}
                className="flex items-center justify-between gap-1 px-1.5 py-0.5 rounded-ui-xs bg-ui-input border border-ui-subtle text-[10.5px]"
              >
                <span className="flex items-center gap-1.5 min-w-0 truncate text-ui-primary">
                  {renderCommandIcon(actionId)}
                  <span className="truncate">{td(entry.label)}</span>
                </span>
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveAction(actionId, -1)}
                    title={t('Move Up')}
                    aria-label={t('Move Up')}
                    className="p-0.5 text-ui-icon-muted hover:text-ui-primary disabled:opacity-25 cursor-pointer"
                  >
                    <ChevronUp className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === config.actionIds.length - 1}
                    onClick={() => moveAction(actionId, 1)}
                    title={t('Move Down')}
                    aria-label={t('Move Down')}
                    className="p-0.5 text-ui-icon-muted hover:text-ui-primary disabled:opacity-25 cursor-pointer"
                  >
                    <ChevronDown className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    data-testid={`quick-palette-remove-action-${actionId}`}
                    onClick={() => removeAction(actionId)}
                    title={t('Remove')}
                    aria-label={t('Remove')}
                    className="p-0.5 text-ui-icon-muted hover:text-ui-danger cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })}
          {config.actionIds.length === 0 && (
            <div className="text-[10px] text-ui-muted py-1 text-center">
              {t('No actions pinned')}
            </div>
          )}
        </div>

        {availableToAdd.length > 0 && config.actionIds.length < MAX_QUICK_PALETTE_ACTIONS && (
          <div className="space-y-1">
            <div className="text-[10px] text-ui-muted">{t('Add Action')}</div>
            <div className="grid grid-cols-2 gap-1 max-h-24 overflow-y-auto overscroll-contain pr-0.5">
              {availableToAdd.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  data-testid={`quick-palette-add-action-${entry.id}`}
                  onClick={() => addAction(entry.id)}
                  className="px-1.5 py-1 rounded-ui-xs bg-ui-control hover:bg-ui-control-hover border border-ui-subtle text-[10px] text-ui-secondary hover:text-ui-primary flex items-center gap-1 truncate cursor-pointer transition-colors"
                >
                  <Plus className="w-2.5 h-2.5 shrink-0 text-ui-accent" />
                  <span className="truncate">{td(entry.shortLabel)}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {!compact && (
        <div className="flex justify-end pt-1">
          <button
            type="button"
            data-testid="quick-palette-reset-btn"
            onClick={onReset}
            className="flex items-center gap-1 px-2 py-1 rounded-ui-xs bg-ui-control hover:bg-ui-control-hover border border-ui-subtle text-[10.5px] text-ui-secondary hover:text-ui-primary cursor-pointer transition-colors"
          >
            <RotateCcw className="w-3 h-3" />
            <span>{t('Reset Defaults')}</span>
          </button>
        </div>
      )}
    </div>
  );
};

export interface QuickPalettePopoverProps {
  pos: { x: number; y: number };
  onClose: () => void;
  brushSettings: BrushSettings;
  onUpdateBrushSettings: (patch: Partial<BrushSettings>) => void;
  commandHandlers?: WorkspaceCommandHandlers;
  onUndo?: () => void;
  onRedo?: () => void;
  onFlipHorizontal?: () => void;
  onResetZoom?: () => void;
  onSwapColors?: () => void;
  hasOpenDocument?: boolean;
}

export const QuickPalettePopover: React.FC<QuickPalettePopoverProps> = ({
  pos,
  onClose,
  brushSettings,
  onUpdateBrushSettings,
  commandHandlers,
  onUndo,
  onRedo,
  onFlipHorizontal,
  onResetZoom,
  onSwapColors,
  hasOpenDocument = true,
}) => {
  const { t, td } = useI18n();
  const length = useLengthFormat();
  const [isEditing, setIsEditing] = useState(false);

  const storedConfig = useUiStore((s) => s.appSettings.quickPalette);
  const config = storedConfig ?? DEFAULT_QUICK_PALETTE_CONFIG;
  const recentColors = useToolStore((s) => s.recentColors);
  const palettesHidden = useWorkspaceStore((s) => s.palettesHidden);
  const quickBrushPanelVisible = useWorkspaceStore((s) => s.quickBrushPanel.visible);

  useEffect(() => {
    notifyOccludersDirty();
    return () => notifyOccludersDirty();
  }, [isEditing, config.showBrushes, config.showColors, config.colorMode, config.showSizeSlider, config.showOpacitySlider, config.actionIds.length, config.customColors.length]);

  // Its height depends on what the user put into it, so it is moved off the edges once measured
  const rootRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = rootRef.current;
    const parent = el?.offsetParent;
    if (!el || !parent) return;
    const keepInside = (at: number, size: number, room: number) =>
      Math.max(EDGE_MARGIN, Math.min(at, room - size - EDGE_MARGIN));
    el.style.left = `${keepInside(pos.x, el.offsetWidth, parent.clientWidth)}px`;
    el.style.top = `${keepInside(pos.y, el.offsetHeight, parent.clientHeight)}px`;
  });

  const effectiveHandlers = useMemo<WorkspaceCommandHandlers>(
    () =>
      commandHandlers ?? {
        onUndo: () => onUndo?.(),
        onRedo: () => onRedo?.(),
        canUndo: Boolean(onUndo),
        canRedo: Boolean(onRedo),
        onFlipHorizontal,
        onResetZoom,
        onSwapColors,
        hasOpenDocument,
      },
    [commandHandlers, hasOpenDocument, onFlipHorizontal, onRedo, onResetZoom, onSwapColors, onUndo]
  );

  const catalogById = useMemo(
    () => new Map(COMMAND_CATALOG.map((entry) => [entry.id, entry])),
    []
  );

  const displayedColors =
    config.colorMode === 'custom' ? config.customColors : recentColors.slice(0, 12);

  const opacityPct = Math.round(Math.max(0.01, Math.min(1, brushSettings.opacity ?? 1)) * 100);

  return (
    <div
      ref={rootRef}
      data-testid="quick-palette-popover"
      data-native-occluder="true"
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      className={`absolute z-50 bg-ui-floating border border-ui-default rounded-ui-md shadow-ui-popover p-2.5 space-y-2 text-[11px] text-ui-primary select-none overscroll-contain ${
        isEditing ? 'w-64 max-h-[calc(100vh-24px)] overflow-y-auto' : 'w-52'
      }`}
      style={{ left: `${pos.x}px`, top: `${pos.y}px` }}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-1 text-[10px] text-ui-muted uppercase tracking-wider">
        <span className="truncate">
          {isEditing ? t('Edit Quick Palette') : t('Quick Palette')}
        </span>
        <div className="flex items-center gap-0.5 shrink-0">
          {isEditing && (
            <button
              type="button"
              data-testid="quick-palette-reset-btn"
              onClick={() => uiStoreActions.resetQuickPalette()}
              title={t('Reset Defaults')}
              aria-label={t('Reset Defaults')}
              className="p-0.5 rounded-ui-xs text-ui-muted hover:text-ui-warning hover:bg-ui-control-hover cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
            </button>
          )}
          <button
            type="button"
            data-testid={isEditing ? 'quick-palette-done-btn' : 'quick-palette-edit-btn'}
            onClick={() => setIsEditing((v) => !v)}
            title={isEditing ? t('Done') : t('Edit Quick Palette')}
            className={`h-5 px-1.5 rounded-ui-xs flex items-center gap-1 normal-case tracking-normal cursor-pointer transition-colors ${
              isEditing
                ? 'bg-ui-accent-subtle text-ui-accent border border-ui-accent-border'
                : 'text-ui-muted hover:text-ui-primary hover:bg-ui-control-hover'
            }`}
          >
            <SlidersHorizontal className="w-2.5 h-2.5" />
            <span>{isEditing ? t('Done') : t('Edit')}</span>
          </button>
          <button
            type="button"
            data-testid="quick-palette-close-btn"
            onClick={onClose}
            aria-label={t('Close')}
            className="hover:text-ui-primary cursor-pointer px-1"
          >
            ×
          </button>
        </div>
      </div>

      {isEditing ? (
        <QuickPaletteEditor
          compact
          config={config}
          onChange={(next) => uiStoreActions.updateQuickPalette(next)}
          onReset={() => uiStoreActions.resetQuickPalette()}
        />
      ) : (
        <>
          {config.showBrushes && <QuickPaletteBrushes onClose={onClose} />}

          {/* Color Swatches */}
          {config.showColors && (
            <div data-testid="quick-palette-colors" className="grid grid-cols-6 gap-1">
              {displayedColors.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => {
                    toolStoreActions.setPrimaryColor(hex, true);
                    onClose();
                  }}
                  className="w-6 h-6 rounded-ui-xs border border-ui-default hover:border-ui-strong cursor-pointer"
                  style={{ backgroundColor: hex }}
                  title={hex.toUpperCase()}
                />
              ))}
              {displayedColors.length === 0 && (
                <div className="col-span-6 text-[10px] text-ui-muted text-center py-1">
                  {t('No colors — click Edit to add')}
                </div>
              )}
            </div>
          )}

          {/* Brush Size Slider */}
          {config.showSizeSlider && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] text-ui-muted">
                <span>{t('Size')}</span>
                <span className="font-ui-mono tabular-nums text-ui-primary">
                  {length.format(brushSettings.size)}
                </span>
              </div>
              <input
                type="range"
                data-testid="quick-palette-size-slider"
                min="1"
                max="300"
                value={Math.round(brushSettings.size)}
                onChange={(e) => onUpdateBrushSettings({ size: Number(e.target.value) })}
                className="w-full"
              />
            </div>
          )}

          {/* Brush Opacity Slider */}
          {config.showOpacitySlider && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] text-ui-muted">
                <span>{t('Opacity')}</span>
                <span className="font-ui-mono tabular-nums text-ui-primary">{opacityPct}%</span>
              </div>
              <input
                type="range"
                data-testid="quick-palette-opacity-slider"
                min="1"
                max="100"
                value={opacityPct}
                onChange={(e) =>
                  onUpdateBrushSettings({ opacity: Number(e.target.value) / 100 })
                }
                className="w-full"
              />
            </div>
          )}

          {/* Customizable Action Buttons */}
          {config.actionIds.length > 0 && (
            <div data-testid="quick-palette-actions" className="grid grid-cols-3 gap-1 pt-0.5">
              {config.actionIds.map((actionId) => {
                const entry = catalogById.get(actionId);
                if (!entry) return null;
                const disabled = isCommandDisabled(actionId, effectiveHandlers);
                const active = isCommandActive(
                  actionId,
                  effectiveHandlers,
                  palettesHidden,
                  quickBrushPanelVisible
                );
                return (
                  <button
                    key={actionId}
                    type="button"
                    data-testid={`quick-palette-action-${actionId}`}
                    disabled={disabled}
                    onClick={() => {
                      executeWorkspaceCommand(actionId, effectiveHandlers);
                      onClose();
                    }}
                    title={td(entry.label)}
                    className={`px-1.5 py-1 rounded-ui-xs border text-[10.5px] truncate transition-colors ${
                      disabled
                        ? 'opacity-35 cursor-not-allowed bg-ui-input border-ui-subtle text-ui-disabled'
                        : active
                          ? 'bg-ui-accent-subtle text-ui-accent border-ui-accent-border cursor-pointer'
                          : 'bg-ui-control hover:bg-ui-control-hover border-ui-subtle text-ui-primary cursor-pointer'
                    }`}
                  >
                    {td(entry.shortLabel)}
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
};
