import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  BookCell,
  findOpening,
  firstPageOf,
  forwardSide,
  getLeafAngles,
  getOpenings,
} from '../../utils/comicReader';
import type { PageSide } from '../../types/project';
import { PageArt, useReaderPages } from './PageArt';
import { prefersReducedMotion, ReaderViewHandle, ReaderViewProps } from './readerView';

/** Strips a turning page is bent in. */
const SEGMENTS = 14;
/** Strips overlap a little, else the page behind shines through between them. */
const OVERLAP_PX = 1.5;
const TURN_MS = 720;
/** For a page turned while the last one is still moving. */
const QUICK_TURN_MS = 320;
const PEEL_MS = 260;
/** How far a page lifts under the mouse. */
const PEEL = 0.035;
const DRAG_THRESHOLD_PX = 6;
/** A page dragged this far is turned when let go. */
const DRAG_TURN = 0.22;
const WHEEL_STEP_PX = 60;
/** One flick of a touchpad turns one page. */
const WHEEL_PAUSE_MS = 220;
/** Share of the window the book takes at most. */
const FIT = { width: 0.95, height: 0.95 };
/** Thickness of the paper beside the open pages. */
const PAPER_EDGE = { perSheet: 0.6, max: 12 };

/** A page between two openings, the lower one first. */
interface Leaf {
  lo: number;
  hi: number;
}

const opposite = (side: PageSide): PageSide => (side === 'left' ? 'right' : 'left');
const easeInOut = (x: number) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
const easeOut = (x: number) => 1 - (1 - x) ** 3;

const CellArt: React.FC<{ cell: BookCell }> = ({ cell: { slot, half } }) =>
  !slot ? (
    <div className="absolute inset-0 bg-white" />
  ) : half ? (
    <div className="absolute inset-y-0" style={{ width: '200%', left: half === 'left' ? 0 : '-100%' }}>
      <PageArt index={slot.index} />
    </div>
  ) : (
    <PageArt index={slot.index} />
  );

/** Darkens a page towards the fold. */
const Gutter: React.FC<{ side: PageSide }> = ({ side }) => (
  <div className={`absolute inset-0 pointer-events-none reader-gutter-${side}`} />
);

/** One strip of a page. `strip` counts from the fold. */
const Face: React.FC<{ cell: BookCell; side: PageSide; strip: number; isBack: boolean }> = React.memo(
  ({ cell, side, strip, isBack }) => (
    <div
      className="absolute inset-0 overflow-hidden"
      style={{ backfaceVisibility: 'hidden', transform: isBack ? 'rotateY(180deg)' : undefined }}
    >
      <div
        className="absolute inset-y-0"
        style={{
          [opposite(side)]: `calc(var(--w) * ${-strip / SEGMENTS})`,
          width: 'var(--w)',
        }}
      >
        <CellArt cell={cell} />
        <Gutter side={side} />
      </div>
      <div
        className="absolute inset-0"
        style={{
          background: `linear-gradient(to ${side}, rgb(0 0 0 / var(--shade-from)), rgb(0 0 0 / var(--shade-to)))`,
          opacity: isBack ? 0.2 : 0.32,
        }}
      />
    </div>
  )
);
Face.displayName = 'Face';

/** The bound book. Pages are turned with a click, a drag, the wheel or the keyboard. */
export const BookView: React.FC<ReaderViewProps> = ({ current, onCurrentChange, isIdle, handleRef }) => {
  const { project, singleBox, spreadBox } = useReaderPages();
  const openings = useMemo(() => getOpenings(project.pages, project.layout), [project]);
  const forward = forwardSide(project.layout);
  const backward = opposite(forward);
  /** 1 when pages are turned to the left. */
  const direction = forward === 'right' ? 1 : -1;

  const [row, setRow] = useState(() => findOpening(openings, current));
  const [leaf, setLeaf] = useState<Leaf | null>(null);
  const [viewport, setViewport] = useState({ width: window.innerWidth, height: window.innerHeight });
  const stageRef = useRef<HTMLDivElement>(null);
  const bookRef = useRef<HTMLDivElement>(null);
  const leafRef = useRef<HTMLDivElement>(null);
  const stripRefs = useRef<Array<HTMLDivElement | null>>([]);
  /** The turn in progress. `goal` is the opening that is shown after it. */
  const turn = useRef({ row, leaf: null as Leaf | null, goal: row, progress: 0, frame: 0 });

  useEffect(() => {
    const handleResize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // A spread can be wider than two single pages: its middle is not trimmed.
  const singleAspect = singleBox.width / singleBox.height;
  const spreadAspect = spreadBox.width / spreadBox.height / 2;
  const widest = openings.some((o) => o.isSpread) ? Math.max(singleAspect, spreadAspect) : singleAspect;
  const height = Math.floor(
    Math.min(viewport.height * FIT.height, (viewport.width * FIT.width) / 2 / widest)
  );

  /** Draws the book at the current progress, without React. */
  const draw = useCallback(() => {
    const book = bookRef.current;
    if (!book) return;
    const { leaf: moving, progress, row: resting } = turn.current;
    const { lo, hi } = moving ?? { lo: resting, hi: resting };
    const mix = (value: (index: number) => number) => value(lo) + (value(hi) - value(lo)) * progress;
    const width = mix((i) => height * (openings[i].isSpread ? spreadAspect : singleAspect));
    // A closed book lies in the middle of the window.
    const shift = mix((i) => Number(!openings[i].right) - Number(!openings[i].left));
    book.style.setProperty('--w', `${width}px`);
    book.style.transform = `translateX(${(shift * width) / 2}px)`;
    const lift = Math.sin(Math.PI * progress);
    book.style.setProperty('--forward-shadow', String(lift * (1 - progress) * 0.9));
    book.style.setProperty('--backward-shadow', String(lift * progress * 0.9));

    const { fold, bend } = getLeafAngles(progress, SEGMENTS);
    if (leafRef.current) leafRef.current.style.transform = `rotateY(${-direction * fold}deg)`;
    stripRefs.current.forEach((strip, i) => {
      if (!strip) return;
      if (i > 0) strip.style.transform = `rotateY(${-direction * bend}deg)`;
      // The steeper the paper, the less light falls on it. From one edge of the strip to the other,
      // so the bend looks round.
      const upright = (at: number) => Math.sin(((fold + bend * at) * Math.PI) / 180);
      strip.style.setProperty('--shade-from', String(upright(i - 0.5)));
      strip.style.setProperty('--shade-to', String(upright(i + 0.5)));
    });
  }, [openings, height, singleAspect, spreadAspect, direction]);
  useLayoutEffect(draw, [draw, row, leaf]);

  const onCurrentChangeRef = useRef(onCurrentChange);
  onCurrentChangeRef.current = onCurrentChange;

  /** Ends the turn at an opening. */
  const rest = useCallback((at: number) => {
    const state = turn.current;
    cancelAnimationFrame(state.frame);
    Object.assign(state, { row: at, goal: at, leaf: null, progress: 0 });
    setRow(at);
    setLeaf(null);
  }, []);

  const animate = useCallback(
    (to: number, ms: number, ease: (x: number) => number, onEnd?: () => void) => {
      const state = turn.current;
      cancelAnimationFrame(state.frame);
      const from = state.progress;
      const start = performance.now();
      const step = (now: number) => {
        const x = ms > 0 ? Math.min(1, Math.max(0, (now - start) / ms)) : 1;
        state.progress = from + (to - from) * ease(x);
        draw();
        if (x < 1) state.frame = requestAnimationFrame(step);
        else onEnd?.();
      };
      state.frame = requestAnimationFrame(step);
    },
    [draw]
  );
  // A resize in the middle of a turn changes `draw`, the running animation keeps the old one.
  useEffect(() => () => cancelAnimationFrame(turn.current.frame), []);

  /** Puts the page between the current opening and another one into the hand. */
  const grab = useCallback(
    (target: number) => {
      const state = turn.current;
      const lo = Math.min(state.row, target);
      const hi = Math.max(state.row, target);
      if (state.leaf?.lo === lo && state.leaf.hi === hi) {
        cancelAnimationFrame(state.frame);
        return;
      }
      rest(state.row);
      state.leaf = { lo, hi };
      state.progress = state.row === lo ? 0 : 1;
      setLeaf(state.leaf);
    },
    [rest]
  );

  /** Lets the page fall onto the side of an opening. */
  const release = useCallback(
    (goal: number, ms: number, ease = easeInOut) => {
      const state = turn.current;
      if (!state.leaf) return;
      state.goal = goal;
      onCurrentChangeRef.current(firstPageOf(openings[goal]));
      animate(goal === state.leaf.hi ? 1 : 0, prefersReducedMotion() ? 0 : ms, ease, () => rest(goal));
    },
    [animate, openings, rest]
  );

  const goTo = useCallback(
    (getTarget: (row: number) => number) => {
      const state = turn.current;
      const isTurning = state.goal !== state.row;
      if (isTurning) rest(state.goal);
      const target = Math.min(openings.length - 1, Math.max(0, getTarget(state.row)));
      if (target === state.row) return;
      grab(target);
      release(target, isTurning ? QUICK_TURN_MS : TURN_MS, isTurning ? easeOut : easeInOut);
    },
    [grab, openings, release, rest]
  );

  useLayoutEffect(() => {
    const handle: ReaderViewHandle = {
      handleKey: (e) => {
        switch (e.key) {
          case 'ArrowRight':
            goTo((r) => r + direction);
            return true;
          case 'ArrowLeft':
            goTo((r) => r - direction);
            return true;
          case ' ':
            goTo((r) => r + (e.shiftKey ? -1 : 1));
            return true;
          case 'ArrowDown':
          case 'PageDown':
            goTo((r) => r + 1);
            return true;
          case 'ArrowUp':
          case 'PageUp':
            goTo((r) => r - 1);
            return true;
          case 'Home':
            goTo(() => 0);
            return true;
          case 'End':
            goTo(() => openings.length - 1);
            return true;
          default:
            return false;
        }
      },
    };
    handleRef.current = handle;
    return () => {
      if (handleRef.current === handle) handleRef.current = null;
    };
  }, [goTo, direction, openings, handleRef]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let distance = 0;
    let lastEvent = 0;
    let isSpent = false;
    const handleWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) return;
      if (e.timeStamp - lastEvent > WHEEL_PAUSE_MS) {
        distance = 0;
        isSpent = false;
      }
      lastEvent = e.timeStamp;
      const isMouse = e.deltaMode !== 0 || Math.abs(e.deltaY) >= 100;
      if (isSpent && !isMouse) return;
      distance += e.deltaMode === 0 ? e.deltaY : Math.sign(e.deltaY) * WHEEL_STEP_PX;
      if (Math.abs(distance) < WHEEL_STEP_PX) return;
      const step = Math.sign(distance);
      distance = 0;
      isSpent = true;
      goTo((r) => r + step);
    };
    stage.addEventListener('wheel', handleWheel, { passive: true });
    return () => stage.removeEventListener('wheel', handleWheel);
  }, [goTo]);

  const isTurning = () => turn.current.goal !== turn.current.row;
  /** 1 for the half of the window the next page is on, else -1. */
  const stepAt = (clientX: number) => (clientX > viewport.width / 2 ? direction : -direction);
  const canStep = (step: number) => openings[turn.current.row + step] !== undefined;

  const drag = useRef<{ x: number; y: number; step: number } | null>(null);
  const endPeel = useCallback(() => {
    const state = turn.current;
    if (state.leaf && state.goal === state.row && !drag.current) {
      animate(state.row === state.leaf.hi ? 1 : 0, PEEL_MS, easeOut, () => rest(state.row));
    }
  }, [animate, rest]);
  useEffect(() => {
    if (isIdle) endPeel();
  }, [isIdle, endPeel]);

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, step: 0 };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const start = drag.current;
    if (!start) {
      // The page under the mouse lifts a little: it can be turned.
      const step = stepAt(e.clientX);
      const can = canStep(step);
      if (stageRef.current) stageRef.current.style.cursor = can ? 'pointer' : '';
      if (isTurning() || e.pointerType === 'touch' || prefersReducedMotion()) return;
      const { row: at, leaf: peeled } = turn.current;
      if (!can) {
        endPeel();
      } else if (peeled?.lo !== Math.min(at, at + step)) {
        grab(at + step);
        animate(step > 0 ? PEEL : 1 - PEEL, PEEL_MS, easeOut);
      }
      return;
    }
    const dx = e.clientX - start.x;
    if (!start.step) {
      if (Math.abs(dx) < DRAG_THRESHOLD_PX) return;
      const step = dx < 0 ? direction : -direction;
      if (isTurning()) rest(turn.current.goal);
      if (!canStep(step)) return;
      start.step = step;
      grab(turn.current.row + step);
    }
    // The free edge follows the pointer across both pages.
    const moved = Math.min(1, Math.max(0, (-dx * direction * start.step) / (2 * height * singleAspect)));
    turn.current.progress = start.step > 0 ? moved : 1 - moved;
    draw();
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    const start = drag.current;
    drag.current = null;
    if (!start) return;
    if (start.step) {
      const { row: at, progress } = turn.current;
      const moved = start.step > 0 ? progress : 1 - progress;
      const isTurned = e.type !== 'pointercancel' && moved > DRAG_TURN;
      const left = isTurned ? 1 - moved : moved;
      release(isTurned ? at + start.step : at, Math.max(200, TURN_MS * left), easeOut);
    } else if (e.type === 'pointerup') {
      goTo((r) => r + stepAt(e.clientX));
    }
  };

  const under = leaf
    ? { [backward]: openings[leaf.lo][backward], [forward]: openings[leaf.hi][forward] }
    : openings[row];
  const front = leaf && openings[leaf.lo][forward];
  const back = leaf && openings[leaf.hi][backward];
  const currentPage = project.pages[current];

  const renderStrip = (strip: number): React.ReactNode =>
    strip < SEGMENTS && (
      <div
        ref={(el) => {
          stripRefs.current[strip] = el;
        }}
        className="absolute inset-y-0"
        style={{
          [backward]: strip ? `calc(var(--w) / ${SEGMENTS})` : 0,
          width: `calc(var(--w) / ${SEGMENTS} + ${strip < SEGMENTS - 1 ? OVERLAP_PX : 0}px)`,
          transformOrigin: backward,
          transformStyle: 'preserve-3d',
        }}
      >
        {front && <Face cell={front} side={forward} strip={strip} isBack={false} />}
        {back && <Face cell={back} side={backward} strip={strip} isBack />}
        {renderStrip(strip + 1)}
      </div>
    );

  return (
    <div
      ref={stageRef}
      data-testid="reader-book"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onPointerLeave={endPeel}
      className="absolute inset-0 flex items-center justify-center overflow-hidden touch-none reader-desk"
    >
      <div
        ref={bookRef}
        className="relative shrink-0"
        style={{
          width: 'calc(var(--w) * 2)',
          height,
          perspective: height * 4.5,
          viewTransitionName: currentPage.spread ? 'reader-page' : undefined,
        }}
      >
        {(['left', 'right'] as const).map((side) => {
          const cell = under[side];
          const sheets = side === backward ? row : openings.length - 1 - row;
          const isCurrent = cell?.slot?.index === current && !currentPage.spread;
          return (
            cell && (
              <div
                key={side}
                className="absolute inset-y-0"
                style={{
                  width: 'var(--w)',
                  [side]: 0,
                  viewTransitionName: isCurrent ? 'reader-page' : undefined,
                }}
              >
                <div
                  className="absolute inset-y-[3px] reader-paper-edge"
                  style={{
                    [side]: -Math.min(PAPER_EDGE.max, sheets * PAPER_EDGE.perSheet),
                    [opposite(side)]: 0,
                  }}
                />
                <div className="absolute inset-0 overflow-hidden">
                  <CellArt cell={cell} />
                  <Gutter side={side} />
                  <div
                    className={`absolute inset-0 pointer-events-none reader-cast-${side}`}
                    style={{ opacity: `var(--${side === forward ? 'forward' : 'backward'}-shadow)` }}
                  />
                </div>
              </div>
            )
          );
        })}
        {leaf && (
          <div
            ref={leafRef}
            className="absolute inset-y-0"
            style={{
              [backward]: 'var(--w)',
              width: 'var(--w)',
              transformOrigin: backward,
              transformStyle: 'preserve-3d',
            }}
          >
            {renderStrip(0)}
          </div>
        )}
      </div>
    </div>
  );
};
