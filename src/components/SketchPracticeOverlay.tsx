import React from 'react';
import { AlertTriangle, CheckCircle2, Loader2, Square, Timer } from 'lucide-react';
import { useI18n } from '../i18n';
import {
  SketchPracticeSession,
  formatSketchCountdown,
} from '../utils/sketchPractice';

export interface SketchPracticeOverlayProps {
  session: SketchPracticeSession;
  remainingMs: number;
  onStop: () => void;
  onDismiss: () => void;
}

export const SketchPracticeOverlay: React.FC<SketchPracticeOverlayProps> = ({
  session,
  remainingMs,
  onStop,
  onDismiss,
}) => {
  const { t } = useI18n();
  const { config, currentIndex, status, savedFiles, error } = session;

  if (status === 'finished') {
    return (
      <div className="fixed inset-x-0 top-12 z-40 flex justify-center pointer-events-none px-4">
        <div
          data-testid="sketch-practice-finished"
          className="pointer-events-auto w-full max-w-md rounded-ui-lg border border-ui-default bg-ui-floating shadow-ui-popover p-3.5 text-xs text-ui-primary space-y-2.5"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-ui-success shrink-0" />
            <span className="font-medium">{t('Sketch Practice Complete')}</span>
          </div>
          <div className="text-[11px] text-ui-secondary break-all leading-relaxed">
            {t('Saved {saved} of {total} drawings to {dir}', {
              saved: savedFiles.length,
              total: config.count,
              dir: config.saveDir,
            })}
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              data-testid="sketch-finish-close-btn"
              onClick={onDismiss}
              className="px-3 py-1 rounded-ui-sm bg-ui-accent text-ui-accent-contrast hover:opacity-90 font-medium cursor-pointer"
            >
              {t('Done')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div className="fixed inset-x-0 top-12 z-40 flex justify-center pointer-events-none px-4">
        <div
          data-testid="sketch-practice-error"
          className="pointer-events-auto w-full max-w-md rounded-ui-lg border border-ui-danger/40 bg-ui-floating shadow-ui-popover p-3.5 text-xs text-ui-primary space-y-2.5"
        >
          <div className="flex items-center gap-2 text-ui-danger">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span className="font-medium">{t('Save failed')}</span>
          </div>
          <div className="text-[11px] text-ui-secondary break-words leading-relaxed">
            {t('Failed to save drawing: {error}', { error: error || '' })}
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-ui-muted">
              {t('Saved {count} drawing(s)', { count: savedFiles.length })}
            </span>
            <button
              type="button"
              onClick={onDismiss}
              className="px-3 py-1 rounded-ui-sm bg-ui-control hover:bg-ui-control-hover border border-ui-default font-medium cursor-pointer"
            >
              {t('Close')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isSaving = status === 'saving';
  const totalSeconds = Math.max(1, config.secondsPerSheet * 1000);
  const remainingRatio = Math.min(1, Math.max(0, remainingMs / totalSeconds));
  const timeText = formatSketchCountdown(remainingMs);
  const isUrgent = !isSaving && remainingMs <= 10_000;
  const savedCount = savedFiles.length;

  return (
    <div className="fixed inset-x-0 top-10 z-40 flex justify-center pointer-events-none px-4">
      <div
        data-testid="sketch-practice-overlay"
        className="pointer-events-auto flex items-center gap-2.5 rounded-ui-lg border border-ui-default bg-ui-floating/95 shadow-ui-popover px-3 py-1.5 text-xs text-ui-primary backdrop-blur-sm"
      >
        <Timer className={`w-3.5 h-3.5 shrink-0 ${isUrgent ? 'text-ui-danger' : 'text-ui-accent'}`} />
        <span className="font-medium whitespace-nowrap tabular-nums">
          {t('Sheet {current} / {total}', {
            current: currentIndex,
            total: config.count,
          })}
        </span>
        <span className="text-ui-muted">·</span>
        {isSaving ? (
          <span className="flex items-center gap-1.5 text-ui-warning whitespace-nowrap">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            {t('Saving current drawing...')}
          </span>
        ) : (
          <>
            <span
              data-testid="sketch-practice-countdown"
              className={`font-ui-mono font-semibold text-sm tabular-nums min-w-[52px] text-center ${
                isUrgent ? 'text-ui-danger animate-pulse' : 'text-ui-primary'
              }`}
            >
              {timeText}
            </span>
            <span className="hidden sm:block w-16 h-1 rounded-full bg-ui-input overflow-hidden shrink-0">
              <span
                className={`block h-full transition-[width] duration-200 ${
                  isUrgent ? 'bg-ui-danger' : 'bg-ui-accent'
                }`}
                style={{ width: `${Math.round(remainingRatio * 100)}%` }}
              />
            </span>
          </>
        )}
        <span className="hidden md:inline text-[10px] text-ui-muted whitespace-nowrap">
          {t('Saved {count}', { count: savedCount })}
        </span>
        <button
          type="button"
          data-testid="sketch-practice-stop-btn"
          disabled={isSaving}
          onClick={onStop}
          title={t('End Practice')}
          className="ml-1 h-6 px-2 rounded-ui-sm border border-ui-default bg-ui-control hover:bg-ui-control-hover text-[11px] text-ui-secondary hover:text-ui-primary disabled:opacity-40 flex items-center gap-1 shrink-0 cursor-pointer"
        >
          <Square className="w-2.5 h-2.5" />
          <span>{t('End Practice')}</span>
        </button>
      </div>
    </div>
  );
};
