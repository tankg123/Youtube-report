// Which tool the tool bar shows as pressed (ui/ToolBar.jsx). Normally the tool of the interaction reducer. A drawer
// of a signing flow that moves and draws its box with tools of the reducer it borrows names its own tool instead:
// while the drawer of "E-sign" is open (drawer id = tool id "esign"), its box is moved with the Select tool and a new
// one is drawn with the area tool of "Sign with certificate" (signing/esign/esignFlow.js); neither is what the user
// chose, so E-sign stays the pressed tool, never "Sign with certificate" (BRIEF-ROUND2 D6). A tool the user picks
// while the drawer is open is shown as itself. The reducer is not changed: this is only what the bar shows.

/** drawer id -> the reducer's tools it borrows (the drawer id is the id of its tool in tools/registry.js) */
const BORROWED = Object.freeze({ esign: Object.freeze(["select", "certSign"]) });

/**
 * @param {{ interaction?: { tool?: string }, drawer?: { id?: string } | null }} state   the UI store's state
 * @returns {string | null}  the id of the tool shown as pressed
 */
export function pressedTool(state) {
  const tool = state?.interaction?.tool ?? null;
  const drawer = state?.drawer?.id;
  return typeof drawer === "string" && Object.hasOwn(BORROWED, drawer) && BORROWED[drawer].includes(tool) ? drawer : tool;
}
