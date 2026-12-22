import { useCallback, useEffect, useRef, useState } from 'react';
import { NewCanvasOptions } from '../types/editor';
import { useDocumentStore } from '../stores';
import { t } from '../i18n';
import {
  SketchPracticeSession,
  SketchPracticeSettings,
  DEFAULT_SKETCH_PRACTICE_SETTINGS,
  authorizeSketchDirectory,
  buildSketchFileName,
  formatSketchStamp,
  joinSketchPath,
  loadSketchPracticeSettings,
  sanitizeSketchSettings,
  saveSketchPng,
  saveSketchPracticeSettings,
} from '../utils/sketchPractice';

export interface UseSketchPracticeParams {
  handleCreateNewCanvas: (options: NewCanvasOptions) => void;
  forceCloseDocument: (id: string) => void;
  showToast: (msg: string) => void;
}

export interface UseSketchPracticeResult {
  isModalOpen: boolean;
  settings: SketchPracticeSettings;
  session: SketchPracticeSession | null;
  remainingMs: number;
  isActive: boolean;
  openModal: () => void;
  closeModal: () => void;
  startPractice: (rawSettings: SketchPracticeSettings) => Promise<string | null>;
  stopPractice: () => void;
  dismissPractice: () => void;
}

function formatSheetName(index: number, total: number): string {
  return `${t('Sketch Practice')} ${index}/${total}`;
}

export function useSketchPractice({
  handleCreateNewCanvas,
  forceCloseDocument,
  showToast,
}: UseSketchPracticeParams): UseSketchPracticeResult {
  const [isModalOpen, setModalOpen] = useState(false);
  const [settings, setSettings] = useState<SketchPracticeSettings>(() => loadSketchPracticeSettings());
  const [session, setSession] = useState<SketchPracticeSession | null>(null);
  const [remainingMs, setRemainingMs] = useState(0);

  const sessionRef = useRef<SketchPracticeSession | null>(null);
  const timeoutGuardRef = useRef(false);
  const createCanvasRef = useRef(handleCreateNewCanvas);
  const closeDocumentRef = useRef(forceCloseDocument);
  const showToastRef = useRef(showToast);
  createCanvasRef.current = handleCreateNewCanvas;
  closeDocumentRef.current = forceCloseDocument;
  showToastRef.current = showToast;

  const commitSession = useCallback((next: SketchPracticeSession | null) => {
    sessionRef.current = next;
    setSession(next);
  }, []);

  const createSheetCanvas = useCallback(
    (config: SketchPracticeSettings, index: number): string | null => {
      createCanvasRef.current({
        name: formatSheetName(index, config.count),
        width: config.width,
        height: config.height,
        dpi: 300,
        aspectRatioPreset: 'custom',
        aspectRatioX: config.width,
        aspectRatioY: config.height,
        lockAspectRatio: false,
        backgroundColor: '#ffffff',
        colorMode: 'color',
        canvasTexture: null,
      });
      return useDocumentStore.getState().activeDocumentId;
    },
    []
  );

  const openModal = useCallback(() => {
    const cur = sessionRef.current;
    if (cur && (cur.status === 'running' || cur.status === 'saving')) {
      showToastRef.current(t('Practice in progress — finish or end it before starting a new one.'));
      return;
    }
    if (cur) commitSession(null);
    setModalOpen(true);
  }, [commitSession]);

  const closeModal = useCallback(() => {
    setModalOpen(false);
  }, []);

  const startPractice = useCallback(
    async (rawSettings: SketchPracticeSettings): Promise<string | null> => {
      const cur = sessionRef.current;
      if (cur && (cur.status === 'running' || cur.status === 'saving')) {
        return t('Practice in progress — finish or end it before starting a new one.');
      }
      const config = sanitizeSketchSettings(rawSettings);
      if (!config.saveDir) {
        return t('Please choose an archive folder first.');
      }
      let authorizedDir: string;
      try {
        authorizedDir = await authorizeSketchDirectory(config.saveDir);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return t('Could not start sketch practice: {error}', { error: msg });
      }
      config.saveDir = authorizedDir;
      saveSketchPracticeSettings(config);
      setSettings(config);

      const stamp = formatSketchStamp(new Date());
      const now = Date.now();
      const docId = createSheetCanvas(config, 1);
      if (!docId) {
        return t('Could not start sketch practice: {error}', {
          error: 'failed to create canvas',
        });
      }
      const nextSession: SketchPracticeSession = {
        config,
        stamp,
        currentIndex: 1,
        deadline: now + config.secondsPerSheet * 1000,
        docId,
        status: 'running',
        savedFiles: [],
      };
      commitSession(nextSession);
      setRemainingMs(config.secondsPerSheet * 1000);
      timeoutGuardRef.current = false;
      showToastRef.current(
        t('Sketch practice started: {count} drawings, {time} each', {
          count: config.count,
          time: `${Math.round(config.secondsPerSheet)}s`,
        })
      );
      return null;
    },
    [commitSession, createSheetCanvas]
  );

  const handleTimeUp = useCallback(async () => {
    const cur = sessionRef.current;
    if (!cur || cur.status !== 'running' || timeoutGuardRef.current) return;
    timeoutGuardRef.current = true;
    const savingSession: SketchPracticeSession = { ...cur, status: 'saving', error: undefined };
    commitSession(savingSession);
    showToastRef.current(t('Time is up — saving current drawing...'));

    try {
      const docId = cur.docId || useDocumentStore.getState().activeDocumentId;
      if (!docId) throw new Error('current canvas is missing');
      const fileName = buildSketchFileName(cur.stamp, cur.currentIndex, cur.config.count);
      const targetPath = joinSketchPath(cur.config.saveDir, fileName);
      await saveSketchPng(docId, targetPath);
      const savedFiles = [...cur.savedFiles, targetPath];

      if (cur.currentIndex >= cur.config.count) {
        commitSession({ ...savingSession, status: 'finished', savedFiles });
        setRemainingMs(0);
        showToastRef.current(
          t('Sketch practice complete! Saved {count} drawing(s) to {dir}', {
            count: savedFiles.length,
            dir: cur.config.saveDir,
          })
        );
        return;
      }

      const nextIndex = cur.currentIndex + 1;
      const nextDocId = createSheetCanvas(cur.config, nextIndex);
      if (!nextDocId) throw new Error('failed to create next canvas');
      // Close the finished sheet tab once the next one is active so long sessions
      // do not keep every previous canvas resident in memory.
      if (docId && docId !== nextDocId) {
        try {
          closeDocumentRef.current(docId);
        } catch {
          // ignore close failures
        }
      }
      const now = Date.now();
      commitSession({
        ...savingSession,
        status: 'running',
        currentIndex: nextIndex,
        docId: nextDocId,
        deadline: now + cur.config.secondsPerSheet * 1000,
        savedFiles,
      });
      setRemainingMs(cur.config.secondsPerSheet * 1000);
      showToastRef.current(
        t('Saved drawing {saved} of {total} — sheet {next} started', {
          saved: cur.currentIndex,
          total: cur.config.count,
          next: nextIndex,
        })
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      commitSession({ ...savingSession, status: 'error', error: msg });
      showToastRef.current(t('Failed to save drawing: {error}', { error: msg }));
    } finally {
      timeoutGuardRef.current = false;
    }
  }, [commitSession, createSheetCanvas]);

  // Countdown ticker (timestamp-based so throttled timers cannot drift the deadline).
  useEffect(() => {
    if (!session || session.status !== 'running') return;
    const tick = () => {
      const cur = sessionRef.current;
      if (!cur || cur.status !== 'running') return;
      const rem = cur.deadline - Date.now();
      setRemainingMs(Math.max(0, rem));
      if (rem <= 0) {
        void handleTimeUp();
      }
    };
    tick();
    const timer = window.setInterval(tick, 200);
    return () => window.clearInterval(timer);
  }, [session?.status, session?.deadline, session?.currentIndex, handleTimeUp]);

  const stopPractice = useCallback(() => {
    const cur = sessionRef.current;
    if (!cur) return;
    if (cur.status === 'saving') return;
    const savedCount = cur.savedFiles.length;
    commitSession(null);
    setRemainingMs(0);
    showToastRef.current(t('Practice ended. {count} drawing(s) saved.', { count: savedCount }));
  }, [commitSession]);

  const dismissPractice = useCallback(() => {
    commitSession(null);
    setRemainingMs(0);
  }, [commitSession]);

  const isActive =
    session?.status === 'running' || session?.status === 'saving';

  return {
    isModalOpen,
    settings: settings || DEFAULT_SKETCH_PRACTICE_SETTINGS,
    session,
    remainingMs,
    isActive,
    openModal,
    closeModal,
    startPractice,
    stopPractice,
    dismissPractice,
  };
}
