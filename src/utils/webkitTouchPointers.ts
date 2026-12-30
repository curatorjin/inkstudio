/**
 * Linux: pointer events for touches on the canvas.
 *
 * WebKitGTK sends no pointer events for a touchscreen before 2.52, only touch events. Since 2.52
 * it does, but `isPrimary` goes to whichever finger comes first in a hash table, so a second
 * finger can look like the start of a new gesture. The canvas gets its touch input from here
 * instead, the same way for every version: one `PointerEvent` for each changed touch.
 *
 * `preventDefault` on the touch events also keeps WebKit from scrolling, zooming and clicking
 * with the same fingers. Touches on panels, dialogs and buttons are left to WebKit.
 */

const CANVAS_SELECTOR = '.canvas-viewport';
const CONTROL_SELECTOR =
  '[data-native-occluder="true"], button, input, select, textarea, a, [role="button"], [role="slider"], [contenteditable="true"]';

/** Clear of the ids WebKit gives to the mouse and to its own touches. */
const FIRST_POINTER_ID = 100_000;

const NATIVE_POINTER_TYPES = [
  'pointerover',
  'pointerenter',
  'pointerdown',
  'pointermove',
  'pointerup',
  'pointercancel',
  'pointerout',
  'pointerleave',
] as const;

interface CanvasTouch {
  pointerId: number;
  isPrimary: boolean;
  target: Element;
}

function isCanvasTarget(target: EventTarget | null): target is Element {
  const el = target as Element | null;
  return (
    typeof el?.closest === 'function' &&
    el.closest(CANVAS_SELECTOR) !== null &&
    el.closest(CONTROL_SELECTOR) === null
  );
}

export function installWebKitTouchPointers(win: Window & typeof globalThis = window): () => void {
  const touches = new Map<number, CanvasTouch>();
  let nextPointerId = FIRST_POINTER_ID;

  const send = (type: string, touch: Touch, entry: CanvasTouch, source: TouchEvent) => {
    const down = type === 'pointerover' || type === 'pointerdown' || type === 'pointermove';
    const button = type === 'pointerdown' || type === 'pointerup' ? 0 : -1;
    const event = new win.PointerEvent(type, {
      bubbles: true,
      cancelable: type !== 'pointercancel',
      composed: true,
      view: win,
      pointerId: entry.pointerId,
      pointerType: 'touch',
      isPrimary: entry.isPrimary,
      clientX: touch.clientX,
      clientY: touch.clientY,
      screenX: touch.screenX,
      screenY: touch.screenY,
      width: Math.max(1, (touch.radiusX || 0) * 2),
      height: Math.max(1, (touch.radiusY || 0) * 2),
      pressure: down ? touch.force || 0.5 : 0,
      button,
      buttons: down ? 1 : 0,
      ctrlKey: source.ctrlKey,
      shiftKey: source.shiftKey,
      altKey: source.altKey,
      metaKey: source.metaKey,
    });
    // The pressed element may be gone by now; the window listeners still need the lift.
    (entry.target.isConnected ? entry.target : win.document).dispatchEvent(event);
  };

  const onTouchStart = (e: TouchEvent) => {
    // A touch whose end never arrived must not keep the next one from being the primary.
    const live = new Set(Array.from(e.touches, (touch) => touch.identifier));
    for (const id of Array.from(touches.keys())) {
      if (!live.has(id)) touches.delete(id);
    }
    for (const touch of Array.from(e.changedTouches)) {
      if (!isCanvasTarget(touch.target)) continue;
      const entry: CanvasTouch = {
        pointerId: nextPointerId++,
        isPrimary: touches.size === 0,
        target: touch.target,
      };
      touches.set(touch.identifier, entry);
      if (e.cancelable) e.preventDefault();
      send('pointerover', touch, entry, e);
      send('pointerdown', touch, entry, e);
    }
  };

  const onTouchMove = (e: TouchEvent) => {
    for (const touch of Array.from(e.changedTouches)) {
      const entry = touches.get(touch.identifier);
      if (!entry) continue;
      if (e.cancelable) e.preventDefault();
      send('pointermove', touch, entry, e);
    }
  };

  const onTouchEnd = (e: TouchEvent) => {
    for (const touch of Array.from(e.changedTouches)) {
      const entry = touches.get(touch.identifier);
      if (!entry) continue;
      touches.delete(touch.identifier);
      if (e.cancelable) e.preventDefault();
      send(e.type === 'touchcancel' ? 'pointercancel' : 'pointerup', touch, entry, e);
      send('pointerout', touch, entry, e);
    }
  };

  /** WebKit's own pointer events for the same touches (2.52+). */
  const dropNativePointer = (e: PointerEvent) => {
    if (e.isTrusted && e.pointerType === 'touch' && isCanvasTarget(e.target)) {
      e.stopImmediatePropagation();
    }
  };

  const options = { capture: true, passive: false };
  win.addEventListener('touchstart', onTouchStart, options);
  win.addEventListener('touchmove', onTouchMove, options);
  win.addEventListener('touchend', onTouchEnd, options);
  win.addEventListener('touchcancel', onTouchEnd, options);
  for (const type of NATIVE_POINTER_TYPES) win.addEventListener(type, dropNativePointer, true);

  return () => {
    win.removeEventListener('touchstart', onTouchStart, options);
    win.removeEventListener('touchmove', onTouchMove, options);
    win.removeEventListener('touchend', onTouchEnd, options);
    win.removeEventListener('touchcancel', onTouchEnd, options);
    for (const type of NATIVE_POINTER_TYPES) win.removeEventListener(type, dropNativePointer, true);
    touches.clear();
  };
}
