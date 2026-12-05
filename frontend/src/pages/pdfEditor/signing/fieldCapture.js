// The pointer of the layer that draws, moves and resizes the rectangle of a visible certificate signature
// (SignFieldLayer.jsx, the position step of the drawer). The layer listens natively on its own element, takes
// the pointer capture and feeds the interaction reducer (tools/interaction.js) of the UI store, like the
// overlay does for the objects of the document (overlay/pointer.js).
//
// While a gesture of the reducer runs, the editor hands out no file (ui/actions.js buildOutput) and runs no
// shortcut. A gesture whose release is never heard must therefore never stay set: it is given up (as Escape
// gives it up) when the browser takes the capture away (lostpointercapture), when a mouse moves with no
// button down, and a pointer the layer still remembers although its gesture is over (the kernel ended it on a
// window blur) does not block the next press.
//
// No DOM types are named here (node:test drives it with an EventTarget): `place(event)` gives the position in
// the page, `over(event)` the page under the pointer, `targetOf(event)` what was pressed, `beforeDown(target)`
// prepares the tool and the selection for that press.
import { gestureRunning } from "../tools/interaction.js";

/**
 * @param {EventTarget & { setPointerCapture?: Function, hasPointerCapture?: Function, releasePointerCapture?: Function }} element
 * @param {{ ui: object, pageId: string, place: Function, over: Function, targetOf: Function, beforeDown?: Function }} options
 * @returns {() => void} removes the listeners (a gesture of this layer that still runs is given up)
 */
export function bindFieldCapture(element, { ui, pageId, place, over, targetOf, beforeDown = () => {} }) {
  let pointer = null;
  const running = () => gestureRunning(ui.getState().interaction);

  // forgets the pointer BEFORE the capture is released: the lostpointercapture that follows is ours, not a loss
  const release = () => {
    const held = pointer;
    pointer = null;
    if (held === null) return;
    try {
      if (element.hasPointerCapture?.(held)) element.releasePointerCapture(held);
    } catch {
      // a capture that is already gone needs no release
    }
  };

  const giveUp = () => {
    release();
    if (running()) ui.runInteraction({ type: "pointercancel" });
  };

  const onDown = (event) => {
    if (event.button !== 0) return;
    if (pointer !== null) {
      if (running()) return; // a second pointer while the first one draws
      pointer = null; // the gesture of the remembered pointer was ended elsewhere (window blur): it is stale
    }
    event.stopPropagation();
    event.preventDefault();
    const target = targetOf(event);
    beforeDown(target);
    pointer = event.pointerId;
    try {
      element.setPointerCapture?.(pointer);
    } catch {
      // without the capture a release outside the layer is not heard: the mouse check below covers that
    }
    ui.runInteraction({ type: "pointerdown", pageId, ...place(event), button: 0, pointerType: event.pointerType || "mouse", target, shift: event.shiftKey, alt: false });
  };

  const onMove = (event) => {
    if (event.pointerId !== pointer) return;
    event.stopPropagation();
    // a mouse that moves with no button down: its release was never heard
    if (event.pointerType === "mouse" && event.buttons === 0) {
      giveUp();
      return;
    }
    ui.runInteraction({ type: "pointermove", ...place(event), shift: event.shiftKey, over: over(event) });
  };

  const onUp = (event) => {
    if (event.pointerId !== pointer) return;
    event.stopPropagation();
    const position = place(event);
    const target = over(event);
    release();
    ui.runInteraction({ type: "pointerup", ...position, over: target });
  };

  const onCancel = (event) => {
    if (event.pointerId !== pointer) return;
    release();
    ui.runInteraction({ type: "pointercancel" });
  };

  // after a release or a cancel of ours `pointer` is null already: only a capture that was TAKEN away counts
  const onLostCapture = (event) => {
    if (event.pointerId !== pointer) return;
    pointer = null;
    if (running()) ui.runInteraction({ type: "pointercancel" });
  };

  // a click must not reach what lies under the layer either
  const swallow = (event) => event.stopPropagation();
  const listeners = [
    ["pointerdown", onDown],
    ["pointermove", onMove],
    ["pointerup", onUp],
    ["pointercancel", onCancel],
    ["lostpointercapture", onLostCapture],
    ["click", swallow],
    ["dblclick", swallow],
    ["contextmenu", swallow]
  ];
  for (const [type, listener] of listeners) element.addEventListener(type, listener);
  return () => {
    for (const [type, listener] of listeners) element.removeEventListener(type, listener);
    if (pointer !== null) giveUp();
  };
}
