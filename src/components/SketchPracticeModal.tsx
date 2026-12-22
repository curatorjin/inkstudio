import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, FolderOpen, Loader2, Timer, X } from 'lucide-react';
import { isImeComposing, useI18n } from '../i18n';
import {
  MAX_SKETCH_CANVAS,
  MAX_SKETCH_COUNT,
  MAX_SKETCH_SECONDS,
  MIN_SKETCH_CANVAS,
  MIN_SKETCH_COUNT,
  MIN_SKETCH_SECONDS,
  SKETCH_SIZE_PRESETS,
  SKETCH_TIME_PRESETS,
  SketchPracticeSettings,
  pickSketchDirectory,
  sanitizeSketchSettings,
} from '../utils/sketchPractice';

export interface SketchPracticeModalProps {
  isOpen: boolean;
  initialSettings: SketchPracticeSettings;
  onClose: () => void;
  onStart: (settings: SketchPracticeSettings) => Promise<string | null>;
}

const inputClass =
  'w-full rounded-ui-sm border border-ui-default bg-ui-input px-2.5 py-1.5 text-xs text-ui-primary placeholder:text-ui-muted/60 focus:border-ui-focus focus:outline-hidden tabular-nums';

export const SketchPracticeModal: React.FC<SketchPracticeModalProps> = ({
  isOpen,
  initialSettings,
  onClose,
  onStart,
}) => {
  const { t } = useI18n();
  const [count, setCount] = useState<number>(initialSettings.count);
  const [minutes, setMinutes] = useState<number>(Math.floor(initialSettings.secondsPerSheet / 60));
  const [seconds, setSeconds] = useState<number>(initialSettings.secondsPerSheet % 60);
  const [width, setWidth] = useState<number>(initialSettings.width);
  const [height, setHeight] = useState<number>(initialSettings.height);
  const [saveDir, setSaveDir] = useState<string>(initialSettings.saveDir);
  const [error, setError] = useState<string | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const [isPicking, setIsPicking] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setCount(initialSettings.count);
    setMinutes(Math.floor(initialSettings.secondsPerSheet / 60));
    setSeconds(initialSettings.secondsPerSheet % 60);
    setWidth(initialSettings.width);
    setHeight(initialSettings.height);
    setSaveDir(initialSettings.saveDir);
    setError(null);
    setIsStarting(false);
    setIsPicking(false);
  }, [isOpen, initialSettings]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!isStarting) onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, isStarting, onClose]);

  const handlePickDirectory = useCallback(async () => {
    if (isPicking) return;
    setIsPicking(true);
    setError(null);
    try {
      const picked = await pickSketchDirectory(saveDir);
      if (picked) setSaveDir(picked);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsPicking(false);
    }
  }, [isPicking, saveDir]);

  const applyTimePreset = (totalSeconds: number) => {
    setMinutes(Math.floor(totalSeconds / 60));
    setSeconds(totalSeconds % 60);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isStarting) return;
    const safeCount = Number(count);
    const safeMinutes = Number(minutes) || 0;
    const safeSeconds = Number(seconds) || 0;
    const totalSeconds = safeMinutes * 60 + safeSeconds;
    const safeWidth = Number(width);
    const safeHeight = Number(height);
    if (!Number.isFinite(safeCount) || safeCount < MIN_SKETCH_COUNT || safeCount > MAX_SKETCH_COUNT) {
      setError(t('Please set a valid number of drawings (1–100).'));
      return;
    }
    if (
      !Number.isFinite(totalSeconds) ||
      totalSeconds < MIN_SKETCH_SECONDS ||
      totalSeconds > MAX_SKETCH_SECONDS
    ) {
      setError(t('Please set a valid time per drawing (at least 5 seconds).'));
      return;
    }
    if (
      !Number.isFinite(safeWidth) ||
      !Number.isFinite(safeHeight) ||
      safeWidth < MIN_SKETCH_CANVAS ||
      safeWidth > MAX_SKETCH_CANVAS ||
      safeHeight < MIN_SKETCH_CANVAS ||
      safeHeight > MAX_SKETCH_CANVAS
    ) {
      setError(t('Please set a valid canvas size (16–8192 px).'));
      return;
    }
    if (!saveDir.trim()) {
      setError(t('Please choose an archive folder first.'));
      return;
    }
    const config = sanitizeSketchSettings({
      count: safeCount,
      secondsPerSheet: totalSeconds,
      width: safeWidth,
      height: safeHeight,
      saveDir: saveDir.trim(),
    });
    setIsStarting(true);
    setError(null);
    try {
      const startError = await onStart(config);
      if (startError) {
        setError(startError);
        setIsStarting(false);
        return;
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setIsStarting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="sketch-practice-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-ui-overlay p-4 select-none"
      onClick={() => {
        if (!isStarting) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="bg-ui-panel border border-ui-default rounded-ui-lg shadow-ui-popover w-[480px] max-w-[96vw] max-h-[92vh] overflow-hidden flex flex-col text-ui-primary text-xs"
      >
        <div className="h-10 px-4 flex items-center justify-between border-b border-ui-subtle bg-ui-header shrink-0">
          <div className="flex items-center gap-2">
            <Timer className="w-3.5 h-3.5 text-ui-accent" />
            <span id="sketch-practice-modal-title" className="font-medium text-ui-primary text-xs">
              {t('Sketch Practice Settings')}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              if (!isStarting) onClose();
            }}
            aria-label={t('Close')}
            title={t('Cancel (Esc)')}
            className="w-6 h-6 flex items-center justify-center text-ui-muted hover:text-ui-primary rounded-ui-sm hover:bg-ui-control-hover transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="p-4 space-y-4 overflow-y-auto">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-ui-secondary" htmlFor="sketch-count">
                {t('Number of Drawings')}
              </label>
              <input
                id="sketch-count"
                type="number"
                min={MIN_SKETCH_COUNT}
                max={MAX_SKETCH_COUNT}
                value={count}
                onChange={(e) => {
                  setCount(Number(e.target.value));
                  setError(null);
                }}
                className={inputClass}
              />
            </div>
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-ui-secondary" htmlFor="sketch-dir">
                {t('Archive Folder')}
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  id="sketch-dir"
                  type="text"
                  value={saveDir}
                  onChange={(e) => {
                    setSaveDir(e.target.value);
                    setError(null);
                  }}
                  placeholder={t('Choose a folder for saved PNGs')}
                  className={`${inputClass} flex-1 min-w-0`}
                />
                <button
                  type="button"
                  data-testid="sketch-pick-folder-btn"
                  disabled={isPicking || isStarting}
                  onClick={() => void handlePickDirectory()}
                  title={t('Choose Folder...')}
                  className="h-7 px-2 rounded-ui-sm border border-ui-default bg-ui-control hover:bg-ui-control-hover text-ui-secondary disabled:opacity-50 flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  {isPicking ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <FolderOpen className="w-3.5 h-3.5" />
                  )}
                  <span>{t('Browse...')}</span>
                </button>
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-ui-secondary">
                {t('Time per Drawing')}
              </span>
              <div className="flex flex-wrap items-center gap-1">
                {SKETCH_TIME_PRESETS.map((preset) => (
                  <button
                    key={preset.seconds}
                    type="button"
                    onClick={() => applyTimePreset(preset.seconds)}
                    className="px-1.5 py-0.5 rounded-ui-xs border border-ui-subtle bg-ui-input text-[10px] text-ui-muted hover:text-ui-primary hover:bg-ui-control-hover cursor-pointer"
                  >
                    {t(preset.label)}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <input
                id="sketch-minutes"
                type="number"
                min={0}
                max={120}
                value={minutes}
                onChange={(e) => {
                  setMinutes(Math.max(0, Number(e.target.value)));
                  setError(null);
                }}
                className={`${inputClass} w-20`}
                aria-label={t('Minutes')}
              />
              <span className="text-ui-muted">{t('Minutes')}</span>
              <input
                id="sketch-seconds"
                type="number"
                min={0}
                max={59}
                value={seconds}
                onChange={(e) => {
                  setSeconds(Math.max(0, Math.min(59, Number(e.target.value))));
                  setError(null);
                }}
                className={`${inputClass} w-20`}
                aria-label={t('Seconds')}
              />
              <span className="text-ui-muted">{t('Seconds')}</span>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-ui-secondary">
                {t('Canvas Size (px)')}
              </span>
              <div className="flex flex-wrap items-center gap-1">
                {SKETCH_SIZE_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => {
                      setWidth(preset.width);
                      setHeight(preset.height);
                      setError(null);
                    }}
                    className="px-1.5 py-0.5 rounded-ui-xs border border-ui-subtle bg-ui-input text-[10px] text-ui-muted hover:text-ui-primary hover:bg-ui-control-hover cursor-pointer"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <input
                id="sketch-width"
                type="number"
                min={MIN_SKETCH_CANVAS}
                max={MAX_SKETCH_CANVAS}
                value={width}
                onChange={(e) => {
                  setWidth(Number(e.target.value));
                  setError(null);
                }}
                className={`${inputClass} w-24`}
                aria-label={t('Canvas Width (px)')}
              />
              <span className="text-ui-muted">×</span>
              <input
                id="sketch-height"
                type="number"
                min={MIN_SKETCH_CANVAS}
                max={MAX_SKETCH_CANVAS}
                value={height}
                onChange={(e) => {
                  setHeight(Number(e.target.value));
                  setError(null);
                }}
                className={`${inputClass} w-24`}
                aria-label={t('Canvas Height (px)')}
              />
              <span className="text-ui-muted">px</span>
            </div>
          </div>

          <p className="text-[11px] leading-relaxed text-ui-muted rounded-ui-md border border-ui-subtle bg-ui-header p-2.5">
            {t(
              'Each drawing opens a new canvas of the size above. When time is up, the drawing is saved as PNG in the archive folder and the next canvas opens automatically.'
            )}
          </p>

          {error && (
            <div className="rounded-ui-md border border-ui-danger/40 bg-ui-danger/15 p-2.5 text-[11px] text-ui-danger flex items-start gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span className="break-words">{error}</span>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-4 py-2.5 border-t border-ui-subtle bg-ui-header shrink-0">
          <button
            type="button"
            disabled={isStarting}
            onClick={onClose}
            className="px-3.5 py-1.5 text-xs font-medium text-ui-primary bg-ui-control hover:bg-ui-control-hover border border-ui-default rounded-ui-sm transition-colors cursor-pointer disabled:opacity-50"
          >
            {t('Cancel')}
          </button>
          <button
            type="submit"
            data-testid="sketch-start-btn"
            disabled={isStarting}
            className="px-4 py-1.5 text-xs bg-ui-accent text-ui-accent-contrast hover:opacity-90 font-medium rounded-ui-sm transition-opacity cursor-pointer disabled:opacity-60 flex items-center gap-1.5"
          >
            {isStarting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{isStarting ? t('Starting...') : t('Start Practice')}</span>
          </button>
        </div>
      </form>
    </div>
  );
};
