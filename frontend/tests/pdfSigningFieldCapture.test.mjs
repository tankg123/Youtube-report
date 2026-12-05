// The pointer of the signature-rectangle layer (signing/fieldCapture.js, used by SignFieldLayer.jsx) against
// the real UI store and interaction reducer: a gesture whose release is never heard (the capture was taken
// away, the button went up outside the window) is given up, so that outputs, which are refused while a gesture
// runs (NOTES M2), are never refused for good; a pointer the layer still remembers after the kernel ended its
// gesture does not block the next press.
import test from "node:test";
import assert from "node:assert/strict";
import { bindFieldCapture } from "../src/pages/pdfEditor/signing/fieldCapture.js";
import { gestureRunning } from "../src/pages/pdfEditor/tools/interaction.js";
import { fileItem, flush, makeKernel } from "./helpers/pdfUiKit.mjs";

/** An element of the layer: an EventTarget with the pointer-capture methods of a DOM element. */
function fakeElement() {
  const element = new EventTarget();
  const captured = new Set();
  element.setPointerCapture = (id) => captured.add(id);
  element.hasPointerCapture = (id) => captured.has(id);
  element.releasePointerCapture = (id) => captured.delete(id);
  // the browser takes the capture away (another element captured, the node left the document ...)
  element.takeCaptureAway = (id) => {
    captured.delete(id);
    element.dispatchEvent(pointer("lostpointercapture", { pointerId: id }));
  };
  return element;
}

function pointer(type, { pointerId = 1, x = 0, y = 0, buttons = 1, button = 0, pointerType = "mouse" } = {}) {
  const event = new Event(type, { cancelable: true });
  Object.assign(event, { pointerId, clientX: x, clientY: y, buttons, button, pointerType, shiftKey: false });
  return event;
}

async function layer() {
  const kernel = makeKernel({ files: { [fileItem("a.pdf", 1).bytes[0]]: { pages: [{}] } } });
  await kernel.actions.openFiles([fileItem("a.pdf", 1)]);
  await flush();
  const pageId = kernel.store.getState().pages[0].id;
  const element = fakeElement();
  const sent = [];
  const ui = {
    getState: () => kernel.ui.getState(),
    runInteraction: (event) => {
      sent.push(event.type);
      return kernel.ui.runInteraction(event);
    }
  };
  kernel.ui.runInteraction({ type: "tool", tool: "certSign" });
  const unbind = bindFieldCapture(element, {
    ui,
    pageId,
    place: (event) => ({ x: event.clientX, y: event.clientY }),
    over: (event) => ({ pageId, x: event.clientX, y: event.clientY }),
    targetOf: () => ({ kind: "page" })
  });
  const running = () => gestureRunning(kernel.ui.getState().interaction);
  return { kernel, element, sent, unbind, running };
}

test("signature rectangle: a capture the browser takes away gives the gesture up", async () => {
  const { element, sent, running, unbind } = await layer();
  element.dispatchEvent(pointer("pointerdown", { x: 10, y: 10 }));
  element.dispatchEvent(pointer("pointermove", { x: 80, y: 60 }));
  assert.equal(running(), true, "a rectangle is being drawn");
  element.takeCaptureAway(1);
  assert.equal(running(), false, "no gesture stays set: outputs are not refused for good");
  assert.equal(sent.at(-1), "pointercancel");
  // our own release afterwards is not a second loss
  element.dispatchEvent(pointer("pointerdown", { x: 10, y: 10 }));
  element.dispatchEvent(pointer("pointerup", { x: 90, y: 70, buttons: 0 }));
  element.dispatchEvent(pointer("lostpointercapture"));
  assert.equal(sent.filter((type) => type === "pointercancel").length, 1, "the lostpointercapture after our release is ignored");
  assert.equal(running(), false);
  unbind();
});

test("signature rectangle: a mouse that moves with no button down ended its drag outside: given up", async () => {
  const { element, running, unbind } = await layer();
  element.dispatchEvent(pointer("pointerdown", { x: 10, y: 10 }));
  element.dispatchEvent(pointer("pointermove", { x: 50, y: 50 }));
  assert.equal(running(), true);
  element.dispatchEvent(pointer("pointermove", { x: 60, y: 60, buttons: 0 }));
  assert.equal(running(), false);
  unbind();
});

test("signature rectangle: after the kernel ended the gesture (window blur) the next press draws again", async () => {
  const { kernel, element, running, unbind } = await layer();
  element.dispatchEvent(pointer("pointerdown", { x: 10, y: 10 }));
  element.dispatchEvent(pointer("pointermove", { x: 50, y: 50 }));
  kernel.ui.runInteraction({ type: "pointercancel" }); // what overlay/pointer.js does on a window blur
  assert.equal(running(), false);
  const press = pointer("pointerdown", { x: 20, y: 20 });
  element.dispatchEvent(press);
  assert.equal(press.defaultPrevented, true, "the layer took the press: the stale pointer did not block it");
  assert.equal(running(), true, "a new rectangle is being drawn");
  element.dispatchEvent(pointer("pointerup", { x: 120, y: 90, buttons: 0 }));
  assert.equal(running(), false);
  unbind();
});

test("signature rectangle: removing the layer in the middle of a drag gives the drag up", async () => {
  const { element, running, unbind } = await layer();
  element.dispatchEvent(pointer("pointerdown", { x: 10, y: 10 }));
  element.dispatchEvent(pointer("pointermove", { x: 50, y: 50 }));
  unbind();
  assert.equal(running(), false);
});
