// Every code the viewer reports, with the names of its parameters (see ../engine/errors.js). The viewer never
// holds a sentence for the user: messages.js turns these codes into translated text.
//
// Thrown as PdfEditorError by the controller's promises:
//   openSource       VIEW_SOURCE_EXISTS, VIEW_FILE_EMPTY, VIEW_INVALID_PDF, VIEW_NO_PAGES, VIEW_PASSWORD_REQUIRED,
//                    VIEW_PASSWORD_INCORRECT, VIEW_PASSWORD_CANCELLED, VIEW_WORKER_FAILED, VIEW_OPEN_FAILED,
//                    and CANCELLED (closeSource / dispose / AbortSignal while the file was opening)
//   getTextLines, renderToCanvas, sampleColors
//                    VIEW_PAGE_UNKNOWN, VIEW_SOURCE_MISSING, VIEW_RENDER_FAILED, CANCELLED
//   getTextLines     also VIEW_FONT_TIMEOUT (nothing is kept for the page: the next call tries again)
// Reported through the "pageerror" event and the render state "error" of a page (never thrown):
//                    VIEW_RENDER_FAILED, VIEW_TEXT_LAYER_FAILED, VIEW_LINK_LAYER_FAILED
// Reported by the check of the pdf.js runtime folder (assetCheck.js; the editor shows it as a notice):
//                    VIEW_ASSETS_UNAVAILABLE
export const CODES = Object.freeze({
  // openSource(sourceId, ...) was called with an id that is already open or opening
  VIEW_SOURCE_EXISTS: Object.freeze(["sourceId"]),
  // a page of the list names a source that is not open (the page stays "pending" on screen)
  VIEW_SOURCE_MISSING: Object.freeze(["sourceId"]),
  // the page id is not in the list given to setPages()
  VIEW_PAGE_UNKNOWN: Object.freeze(["pageId"]),
  // zero bytes
  VIEW_FILE_EMPTY: Object.freeze([]),
  // not a PDF, truncated, or damaged beyond what pdf.js repairs
  VIEW_INVALID_PDF: Object.freeze([]),
  // a PDF that opens and has no page at all: nothing to show, nothing the document model could hold
  VIEW_NO_PAGES: Object.freeze([]),
  // the file is encrypted and neither a password nor an onPassword callback was given
  VIEW_PASSWORD_REQUIRED: Object.freeze([]),
  // the password given in the options is wrong and there is no onPassword callback to ask again
  VIEW_PASSWORD_INCORRECT: Object.freeze([]),
  // onPassword answered null: the user closed the password prompt
  VIEW_PASSWORD_CANCELLED: Object.freeze([]),
  // the pdf.js worker could not be started or crashed while the file was opening
  VIEW_WORKER_FAILED: Object.freeze([]),
  // pdf.js refused the file for another reason; `reason` is the name of its exception (for logs)
  VIEW_OPEN_FAILED: Object.freeze(["reason"]),
  // a page could not be drawn; `pageNumber` is the 1-based position in the list
  VIEW_RENDER_FAILED: Object.freeze(["pageNumber"]),
  // the page is drawn but its text cannot be selected or searched on screen
  VIEW_TEXT_LAYER_FAILED: Object.freeze(["pageNumber"]),
  // the page is drawn but its links are not clickable
  VIEW_LINK_LAYER_FAILED: Object.freeze(["pageNumber"]),
  // a font of the page was not handed over by pdf.js within FONT_WAIT_MS (fontWait.js): its text lines are not
  // built with a font missing; `font` is the internal name of pdf.js (for logs)
  VIEW_FONT_TIMEOUT: Object.freeze(["font"]),
  // the folder with the character maps, standard fonts and image decoders of pdf.js does not answer with real
  // files: pages can be drawn without some of their text or pictures, and pdf.js reports no error for it
  VIEW_ASSETS_UNAVAILABLE: Object.freeze([])
});
