// The download-name field of the application bar as a small state machine without React (ui/AppBar.jsx FileName
// renders it; tests/pdfUiSettleInput.test.mjs runs it against the real kernel).
//
//   focus, typing        the field holds a DRAFT; the document keeps its name
//   Enter, leaving it    the draft becomes the name of the document: apply()
//   Escape               the draft is given up, the name of the document stays: giveUp()
//   a way out            Ctrl+S or Ctrl+P cause neither Enter nor blur. While the field holds a draft it has told
//                        the kernel how to apply it (actions.registerPendingInput), and the kernel does so before
//                        it reads the document for an output (actions.settleInput): the file is named what the
//                        field shows. The draft is then applied and GONE, although the field still has the
//                        keyboard: the field shows the name of the document again and is no longer being edited.
//                        Typing on starts a new draft; Escape gives up only that one.
//
// No DOM and no text for the user.

/**
 * @param {object} deps
 * @param {() => string} deps.getName                        the name of the document (state.fileName)
 * @param {(name: string) => void} deps.setName              store.setFileName
 * @param {(commit: () => void) => (() => void)} [deps.registerPendingInput]   actions.registerPendingInput
 * @param {(draft: string | null) => void} [deps.onChange]   the draft changed (the component renders again)
 */
export function createFileNameField({ getName, setName, registerPendingInput = null, onChange = null }) {
  let draft = null; // null = not being edited: the field shows the name of the document
  let unregister = null;

  function set(next) {
    if (next === draft) return;
    draft = next;
    // one registration per draft: the kernel applies a draft once, a new one registers again
    unregister?.();
    unregister = draft !== null && typeof registerPendingInput === "function" ? registerPendingInput(apply) : null;
    onChange?.(draft);
  }

  /** Enter, blur, the settle step of the kernel. @returns {boolean} true when there was a draft to apply */
  function apply() {
    if (draft === null) return false;
    const name = draft;
    set(null);
    setName(name);
    return true;
  }

  return {
    /** The typed name, or null while the field is not being edited. */
    get draft() {
      return draft;
    },
    /** What the field shows. */
    value: () => (draft === null ? String(getName() ?? "") : draft),
    /** The field got the keyboard: it starts from the name of the document. */
    focus() {
      if (draft === null) set(String(getName() ?? ""));
    },
    type(text) {
      set(String(text ?? ""));
    },
    apply,
    /** Escape: the draft is dropped. */
    giveUp() {
      set(null);
    },
    /** The field goes away: nothing of it stays registered with the kernel. */
    dispose() {
      unregister?.();
      unregister = null;
    }
  };
}
