// What an XMP packet SAYS, for the comparison of two revisions (./revisionDiff.js). Browser + Node, no dependency.
//
// A writer that saves a document serialises the packet again: other prefixes, attributes instead of elements,
// another order, another padding, new dates. Compared as text every honest save would look like a change of the
// document properties. So two packets are compared as SETS OF STATEMENTS: (the property, its text value), where a
// property is the namespace and local name of every element on the way down (the prefix is only a spelling), and
// the value is an element text, an attribute value or an rdf:resource. Ignored: the wrapper (x:xmpmeta and its
// toolkit attribute), the rdf containers themselves (rdf:RDF, rdf:Description, rdf:Bag / Seq / Alt / li),
// xmlns declarations, rdf:about, processing instructions, comments, layout and padding, the order of the
// properties, and the statements a save always refreshes (BOOKKEEPING: they mirror /ModDate and /Producer of the
// document information, or count the saves).
//
// What decides WHICH value a reader is shown is a part of the statement, so that two values cannot change places
// unseen:
//   - a list of alternatives (rdf:Alt): the one a viewer shows by default (the first with xml:lang "x-default",
//     else the first) is the value of the property; every other one is known by its language, and a second one of
//     the same language by its place among them. xml:lang is ignored otherwise;
//   - any other list (rdf:Seq, rdf:Bag; writers keep the order of both): the place of every item after the first;
//   - a property that is given more than once (no honest packet does that): every further one is numbered.
//
// NOT EVERY VIEWER READS A PACKET THAT WAY (fix round 4b). pdf.js, the viewer of Firefox and of this editor, keys
// the properties by their name AS WRITTEN (prefix and all, lower-cased; of two with one name the last wins), finds
// them only below elements written "rdf:RDF" and "rdf:Description", and shows as the title the text of ALL
// alternatives of dc:title in the order of the list. A packet with the same set of statements can therefore show
// such a viewer another title: the prefixes of two properties change places, dc:Title and dc:title do, a
// description with another namespace behind "dc" moves, the title becomes visible or invisible under another
// prefix (the viewer then shows the title of the document information instead). So the properties a prefix-keyed
// viewer shows (AS_WRITTEN: title, authors, keywords, description) are statements a SECOND time, the way such a
// viewer reads them: under their name as written, every value in the order of the packet. Everything else keeps
// the tolerance above: honest writers do rename prefixes of namespaces they do not know and move simple
// properties into attributes (pyHanko writes xmpMM as "ns0"), but the dc: properties are lists and stay elements.
//
// The reader is small and tolerant about RDF, but strict about XML: a packet that is not well formed, that
// declares a DOCTYPE (entities of its own), or that is written in an encoding this reader does not know has no
// statements (null), and the caller counts it as changed. It never guesses. Its work grows with the length of the
// packet and with nothing else: a packet beyond the limits below (longer, more elements or nested deeper than any
// real packet) has no statements either. That holds for what it WRITES DOWN as well (fix round 6, review 6): the
// statements of a packet are a few times its text at most, and a packet that asks for more (a property a
// prefix-keyed viewer shows, nested in itself a hundred times around megabytes of text: every level is a statement
// with all of that text) has no statements. Until round 6 the limits bounded the input alone, and one read of such
// a packet of 8 MB cost seconds and most of a gigabyte.
//
// WHAT "READ BY EVERY READER" RESTS ON (fix round 5b). The comparison says "housekeeping" only between two packets
// that every reader reads and that say the same (NOTES M26), and it takes "this reader has statements for it" as
// "every reader reads it". That holds only as far as this reader is no laxer than the readers it stands for:
//   - a reader that parses XML by the book (the toolkit of Acrobat) reads NOTHING from a packet that is not a
//     well-formed document with namespaces. So this reader refuses what such a parser refuses, as far as it knows:
//     anything but white space, comments and instructions outside the one element of the document (a CDATA section,
//     a second element, a no-break space: the white space of XML is space, tab, CR and LF and nothing else); a name
//     that is no name, a prefix nobody declared, an attribute given twice under two prefixes of one namespace, two
//     attributes with nothing between them; "--" inside a comment, "]]>" in text, a character XML does not allow
//     (also as a reference), an XML declaration anywhere but at the very start. A NAME is ASCII here and nothing
//     else (fix round 6, review 6): until then a name could hold any letter, digit or mark of Unicode, which is
//     MORE than XML allows in places ("a" with a superscript two, letters beyond the tables of XML 1.0): expat and
//     libxml2 read nothing from a packet with such a name in a declaration or an instruction, where it makes no
//     statement, and the packet counted as one every reader reads. And "xmlns:" with nothing behind the colon
//     declares nothing for any parser that knows namespaces;
//   - pdf.js does not parse by the book, and what it shows is modelled here as it reads (the statements "as
//     written" below are a port of its MetadataParser, checked against pdf.js itself by tests/pdfSignXmpViewer):
//     its document element is the FIRST NODE of the packet; text that is more than the white space of XML, and
//     every CDATA section (also an empty one), is a node; dc:creator and dc:subject are the rdf:li items of their
//     first child NODE when that is a list written "rdf:Bag", "rdf:Seq" or "rdf:Alt", and nothing otherwise (a
//     property without any child node leaves what an earlier one said); the other properties are all their text,
//     white space inside CDATA sections included; and before it parses, it rewrites text that follows a ">" as
//     octal escapes of UTF-16 (an old writer's packets), wherever that stands, also inside a comment. The viewer's
//     statements are therefore read from the text as the viewer rewrites it.

const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const XML = "http://www.w3.org/XML/1998/namespace";
const XMLNS = "http://www.w3.org/2000/xmlns/";
const META = "adobe:ns:meta/";
const key = (namespace, local) => `{${namespace}}${local}`;

/** A packet longer than this (as stored after its filters) is not read: the caller need not even decode more. */
export const MAX_PACKET_BYTES = 8 * 1024 * 1024;
// A packet with more elements, or nested deeper, has no statements (it then never counts as "the same" as
// another one: a later rewrite reads as changed properties). Real packets stay below both: structures inside
// lists inside structures nest a dozen levels, and the largest real packets are flat (an edit history of
// thousands of events; the "document ancestors" list that one picture editor lets grow to a hundred thousand
// entries and writes into its PDFs). The DEPTH is what keeps the work small: a shown property nested in itself
// costs its depth times its text at every level, so 2000 chains of 96 titles took over a second and half a
// gigabyte for ONE read, and a file may hold several such packets (round 6: the depth lowered from 100, the
// elements from 200000; what a file can cost in all is bounded by the caller, MAX_PACKET_WORK in revisionDiff.js).
const MAX_ELEMENTS = 150000;
const MAX_DEPTH = 48;
/** The statements of a packet may hold this many characters per character of its text (and always the minimum). */
const STATEMENT_FACTOR = 4;
const MIN_STATEMENT_CHARACTERS = 1024 * 1024;

/** Top-level properties that every save refreshes: the mirrors of /ModDate and /Producer, and the packet's own bookkeeping. */
const BOOKKEEPING = new Set([
  key("http://ns.adobe.com/xap/1.0/", "ModifyDate"),
  key("http://ns.adobe.com/xap/1.0/", "MetadataDate"),
  key("http://ns.adobe.com/pdf/1.3/", "Producer"),
  key("http://ns.adobe.com/xap/1.0/mm/", "InstanceID"),
  key("http://ns.adobe.com/xap/1.0/mm/", "History")
]);
/** The names (as written, lower-cased) under which a prefix-keyed viewer looks for what it shows of a document. */
const AS_WRITTEN = new Set(["dc:title", "dc:creator", "dc:subject", "dc:description"]);
/** Of these, the ones such a viewer reads as a list: the items of the first child node, when that is a list. */
const AS_LIST = new Set(["dc:creator", "dc:subject"]);
const LISTS_AS_WRITTEN = new Set(["rdf:bag", "rdf:seq", "rdf:alt"]);
const TOOLKIT = key(META, "xmptk");
const ENTITIES = Object.freeze({ amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" });
/** The white space of XML, and of the parsers of viewers: these four characters and no other (not a no-break space, not a form feed). */
const isSpace = (char) => char === " " || char === "\n" || char === "\r" || char === "\t";
function isBlank(text) {
  for (let i = 0; i < text.length; i++) if (!isSpace(text[i])) return false;
  return true;
}
/** A text without the white space of XML at its ends. */
function trimmed(text) {
  let start = 0;
  let end = text.length;
  while (start < end && isSpace(text[start])) start++;
  while (end > start && isSpace(text[end - 1])) end--;
  return start === 0 && end === text.length ? text : text.slice(start, end);
}
// A name without a colon: ASCII, and there exactly what XML allows. That is less than any edition of XML allows
// and as much as the name of every property of a real packet needs; a name with anything else in it makes the
// packet one this reader does not read (see the head of this file: the classes of Unicode are no substitute for
// the tables of XML, they allow what parsers refuse).
const NC_NAME = /^[A-Za-z_][-.0-9A-Za-z_]*$/;
/** The prefix and the local part of a name as written ("dc:title" -> ["dc", "title"]; no prefix: ""), or null when it is no name. */
function splitName(raw) {
  const colon = raw.indexOf(":");
  const prefix = colon < 0 ? "" : raw.slice(0, colon);
  const local = colon < 0 ? raw : raw.slice(colon + 1);
  if ((colon >= 0 && !NC_NAME.test(prefix)) || !NC_NAME.test(local)) return null;
  return [prefix, local];
}
/** True when a text holds a character no XML document holds: a control character but tab, LF and CR, or one of the two that are no characters. */
function hasForbiddenCharacter(text) {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 ? code !== 0x9 && code !== 0xa && code !== 0xd : code >= 0xfffe) return true;
  }
  return false;
}
const isXmlChar = (code) => code === 0x9 || code === 0xa || code === 0xd || (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) || (code >= 0x10000 && code <= 0x10ffff);
/** The XML declaration: only at the very start, version 1.0, and no other encoding than the one the bytes were read in. */
const XML_DECLARATION = /^<\?xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(?:"1\.0"|'1\.0')(?:[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(?:"([A-Za-z][-A-Za-z0-9._]*)"|'([A-Za-z][-A-Za-z0-9._]*)'))?(?:[ \t\r\n]+standalone[ \t\r\n]*=[ \t\r\n]*(?:"(?:yes|no)"|'(?:yes|no)'))?[ \t\r\n]*\?>/;

/**
 * The packet as text: { text, encoding } for UTF-8 or UTF-16 (with or without a byte order mark); null for anything
 * else. utf8Only: the reading every viewer shares (NOTES M26). pdf.js takes the bytes of the packet for UTF-8 and
 * nothing else, so a packet in UTF-16 is one it does not read; a UTF-8 byte order mark is fine. A NUL character is
 * no text of an XML document in any encoding (and is what UTF-16 without a mark looks like to a UTF-8 reader).
 */
function decodePacket(bytes, utf8Only = false) {
  if (!(bytes instanceof Uint8Array) || bytes.length > MAX_PACKET_BYTES) return null;
  // UTF-32 starts with two zero bytes, or with FF FE 00 00
  if (bytes.length >= 4 && ((bytes[0] === 0 && bytes[1] === 0) || (bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0 && bytes[3] === 0))) return null;
  let encoding = "utf-8";
  if (utf8Only) {
    if (bytes.includes(0)) return null;
  } else if (bytes.length >= 2) {
    if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = "utf-16be";
    else if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = "utf-16le";
    else if (bytes[0] === 0 && bytes[1] !== 0) encoding = "utf-16be";
    else if (bytes[0] !== 0 && bytes[1] === 0) encoding = "utf-16le";
  }
  try {
    return { text: new TextDecoder(encoding, { fatal: true }).decode(bytes), encoding };
  } catch {
    return null;
  }
}

/**
 * Character references and the five entities of XML; null for anything else (a packet has no DTD to define more),
 * and for a reference to a character that no XML document holds.
 */
function decodeEntities(text) {
  if (!text.includes("&")) return text;
  let failed = false;
  const out = text.replace(/&([^;&<]*);?/g, (whole, name) => {
    if (!whole.endsWith(";")) failed = true;
    else if (Object.prototype.hasOwnProperty.call(ENTITIES, name)) return ENTITIES[name];
    else if (/^#x[0-9a-fA-F]{1,6}$/.test(name) || /^#[0-9]{1,7}$/.test(name)) {
      const code = name[1] === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      if (isXmlChar(code)) return String.fromCodePoint(code);
      failed = true;
    } else failed = true;
    return "";
  });
  return failed ? null : out;
}

/**
 * The text of a packet as pdf.js rewrites it before it parses (MetadataParser._repair of pdf.js 6.5, ported as it
 * is): what stands in front of the first "<" goes, and text that follows a ">" as octal escapes of UTF-16BE behind
 * the byte order mark (an old writer's packets) becomes that text, up to the next "<", wherever the ">" stands.
 */
function asViewerRewrites(text) {
  return text.replace(/^[^<]+/, "").replaceAll(/>\\376\\377([^<]+)/g, (all, codes) => {
    const bytes = codes
      .replaceAll(/\\([0-3])([0-7])([0-7])/g, (escape, d1, d2, d3) => String.fromCharCode(d1 * 64 + d2 * 8 + d3 * 1))
      .replaceAll(/&(amp|apos|gt|lt|quot);/g, (entity, name) => ENTITIES[name]);
    const out = [">"];
    for (let i = 0; i < bytes.length; i += 2) {
      const code = bytes.charCodeAt(i) * 256 + bytes.charCodeAt(i + 1);
      if (code >= 32 && code < 127 && code !== 60 && code !== 62 && code !== 38) out.push(String.fromCharCode(code));
      else out.push(`&#x${(0x10000 + code).toString(16).substring(1)};`);
    }
    return out.join("");
  });
}
/** Where that rewriting can apply at all (asked before the text is copied). */
const VIEWER_REWRITES = ">\\376\\377";

/**
 * A tree of the elements of a well-formed document: { namespace, local, raw (the name as written), attributes:
 * [{ namespace, local, value }], children, text (its own text), content (its texts, CDATA sections and children in
 * their order: a text as a string, a section as { cdata }) } under a root without a name; null when the text is not
 * a well-formed document with namespaces as far as this reader knows the rules (see the head of this file),
 * declares a DOCTYPE, or is beyond the limits.
 * encoding: what the bytes were read as; an XML declaration that names another one is another reading.
 * The namespace declarations in force are a chain from an element to its parents (never a copy per element), and
 * the names of the attributes of one element are a set: the work is linear in the length of the text.
 */
function parseXml(text, encoding = "utf-8") {
  if (hasForbiddenCharacter(text)) return null;
  const root = { namespace: "", local: "", attributes: [], children: [], text: "", content: [], raw: null, scope: { own: new Map([["xml", XML]]), parent: null } };
  const open = [root];
  let elements = 0;
  /** A piece of text (decoded), or the content of a CDATA section, where it stands. */
  const addText = (chunk, section = false) => {
    if (chunk === null) return false;
    const top = open[open.length - 1];
    // outside the element of the document: white space and nothing else (a CDATA section is no white space)
    if (top === root) return !section && isBlank(chunk);
    if (section) {
      // (kept also when it is empty: the parser of a viewer makes a node of every section)
      top.text += chunk;
      top.content.push({ cdata: chunk });
    } else if (chunk !== "") {
      top.text += chunk;
      top.content.push(chunk);
    }
    return true;
  };
  /** The namespace a prefix stands for where `scope` is in force (undefined: nobody declared it). */
  const declared = (scope, prefix) => {
    for (let at = scope; at; at = at.parent) if (at.own.has(prefix)) return at.own.get(prefix);
    return undefined;
  };
  /** The namespace and the local part of a name as written; null for what is no name, or has a prefix nobody declared. */
  const resolve = (scope, name, isAttribute) => {
    const parts = splitName(name);
    if (!parts) return null;
    const [prefix, local] = parts;
    if (!prefix) return { namespace: isAttribute ? "" : (declared(scope, "") || ""), local };
    const namespace = prefix === "xmlns" ? undefined : declared(scope, prefix);
    return namespace === undefined ? null : { namespace, local };
  };
  let at = 0;
  while (at < text.length) {
    const lt = text.indexOf("<", at);
    const run = text.slice(at, lt < 0 ? text.length : lt);
    if (run.includes("]]>") || !addText(decodeEntities(run))) return null;
    if (lt < 0) break;
    if (text.startsWith("<?", lt)) {
      const end = text.indexOf("?>", lt + 2);
      if (end < 0) return null;
      // the target of the instruction: a name; "xml" is the declaration, which stands at the very start or nowhere
      let p = lt + 2;
      while (p < end && !isSpace(text[p])) p++;
      const target = text.slice(lt + 2, p);
      if (!NC_NAME.test(target)) return null;
      if (target.toLowerCase() === "xml") {
        const declaration = lt === 0 && target === "xml" ? XML_DECLARATION.exec(text.slice(0, end + 2)) : null;
        if (!declaration || declaration[0].length !== end + 2) return null;
        const named = (declaration[1] || declaration[2] || "").toLowerCase().replace("-", "");
        if (named && named !== encoding.replace("-", "") && !(named === "utf16" && encoding.startsWith("utf-16"))) return null;
      }
      at = end + 2;
    } else if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      if (end < 0) return null;
      const body = text.slice(lt + 4, end);
      if (body.includes("--") || body.endsWith("-")) return null;
      at = end + 3;
    } else if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt + 9);
      if (end < 0 || !addText(text.slice(lt + 9, end), true)) return null;
      at = end + 3;
    } else if (text[lt + 1] === "!") {
      return null; // a DOCTYPE or another declaration: entities of its own, nothing this reader follows
    } else if (text[lt + 1] === "/") {
      const end = text.indexOf(">", lt + 2);
      const top = open[open.length - 1];
      if (end < 0 || top === root) return null;
      // (the name as it was opened, then white space at most)
      let nameEnd = end;
      while (nameEnd > lt + 2 && isSpace(text[nameEnd - 1])) nameEnd--;
      if (text.slice(lt + 2, nameEnd) !== top.raw) return null;
      open.pop();
      at = end + 1;
    } else {
      // a start tag: its name, then attributes up to ">" or "/>"
      let p = lt + 1;
      const nameStart = p;
      while (p < text.length && !isSpace(text[p]) && text[p] !== ">" && text[p] !== "/" && text[p] !== "=" && text[p] !== "<") p++;
      const raw = text.slice(nameStart, p);
      if (!raw) return null;
      const parent = open[open.length - 1];
      // (a document has ONE element: a second one is no part of it, and readers differ in what they make of it)
      if (parent === root && root.children.length) return null;
      elements += 1;
      if (elements > MAX_ELEMENTS || open.length > MAX_DEPTH) return null;
      const attributes = [];
      const names = new Set();
      let own = null; // the namespaces this element declares
      let selfClosing = false;
      for (;;) {
        const before = p;
        while (p < text.length && isSpace(text[p])) p++;
        if (p >= text.length) return null;
        if (text[p] === ">") {
          p++;
          break;
        }
        if (text[p] === "/") {
          if (text[p + 1] !== ">") return null;
          selfClosing = true;
          p += 2;
          break;
        }
        // (white space stands between the name and an attribute, and between two attributes)
        if (p === before) return null;
        const attributeStart = p;
        while (p < text.length && !isSpace(text[p]) && text[p] !== "=" && text[p] !== ">" && text[p] !== "/" && text[p] !== "<") p++;
        const name = text.slice(attributeStart, p);
        while (p < text.length && isSpace(text[p])) p++;
        if (!name || text[p] !== "=") return null;
        p++;
        while (p < text.length && isSpace(text[p])) p++;
        const quote = text[p];
        if (quote !== "\"" && quote !== "'") return null;
        const close = text.indexOf(quote, p + 1);
        if (close < 0) return null;
        const written = text.slice(p + 1, close);
        const value = decodeEntities(written);
        if (value === null || written.includes("<") || names.has(name)) return null;
        names.add(name);
        if (name === "xmlns" || name.startsWith("xmlns:")) {
          const prefix = name === "xmlns" ? "" : name.slice(6);
          // what the rules of namespaces do not allow to be declared: a prefix that is no name (also none at all
          // behind the colon) or is "xmlns", a prefix bound to nothing, "xml" bound to anything but its own
          // namespace, anything else bound to that one
          if (name !== "xmlns" && (!NC_NAME.test(prefix) || prefix === "xmlns" || value === "")) return null;
          if (value === XMLNS || (prefix === "xml") !== (value === XML)) return null;
          if (!own) own = new Map();
          own.set(prefix, value);
        } else attributes.push({ name, value });
        p = close + 1;
      }
      const scope = own ? { own, parent: parent.scope } : parent.scope;
      const named = resolve(scope, raw, false);
      if (!named) return null;
      const resolved = [];
      const expanded = new Set();
      for (const attribute of attributes) {
        const name = resolve(scope, attribute.name, true);
        if (!name) return null;
        // (one attribute under two prefixes of the same namespace is the same attribute given twice)
        const id = key(name.namespace, name.local);
        if (expanded.has(id)) return null;
        expanded.add(id);
        resolved.push({ ...name, value: attribute.value });
      }
      const element = { ...named, attributes: resolved, children: [], text: "", content: [], raw, scope };
      parent.children.push(element);
      parent.content.push(element);
      if (!selfClosing) open.push(element);
      at = p;
    }
  }
  return open.length === 1 ? root : null;
}

const isRdf = (element, local) => element.namespace === RDF && element.local === local;
const isContainer = (element) => element.namespace === RDF && (element.local === "Bag" || element.local === "Seq" || element.local === "Alt");
const isLanguage = (attribute) => attribute.namespace === XML && attribute.local === "lang";
const languageOf = (element) => (element.attributes.find(isLanguage)?.value || "").toLowerCase();
/** The same path with a mark on its last property (which alternative, which place in a list, which repetition). */
const marked = (path, mark) => (mark ? [...path.slice(0, -1), `${path[path.length - 1]}${mark}`] : path);
/** The name of an element as a prefix-keyed viewer knows it: as written, lower-cased. */
const written = (element) => String(element.raw || "").toLowerCase();

// ---- an element as the parser of pdf.js keeps it ------------------------------------------------------------------
const isSection = (piece) => typeof piece.cdata === "string";
/**
 * The child nodes of an element for pdf.js: its elements, its CDATA sections (every one, also an empty one), and its
 * texts that are more than the white space of XML (a no-break space is a node).
 */
const viewerNodes = (element) => element.content.filter((piece) => typeof piece !== "string" || !isBlank(piece));
/** All the text below an element as pdf.js joins it: the text of every such node in the order of the document. */
function viewerText(element) {
  const out = [];
  const open = [[element.content, 0]];
  while (open.length) {
    const frame = open[open.length - 1];
    if (frame[1] >= frame[0].length) {
      open.pop();
      continue;
    }
    const piece = frame[0][frame[1]++];
    if (typeof piece === "string") {
      if (!isBlank(piece)) out.push(piece);
    } else if (isSection(piece)) out.push(piece.cdata);
    else open.push([piece.content, 0]);
  }
  return out.join("");
}
/**
 * What pdf.js reads from one property it shows (MetadataParser._parse / _parseArray of pdf.js 6.5):
 *   dc:title, dc:description   all the text below it, trimmed as JavaScript trims;
 *   dc:creator, dc:subject     the texts of the items written "rdf:li" of its FIRST child node, when that node is a
 *                              list written "rdf:Bag", "rdf:Seq" or "rdf:Alt"; no items when it is anything else
 *                              (a text, a section, another element); null when the property has no child node at
 *                              all: pdf.js then leaves what an earlier property of that name said.
 */
function viewerValue(name, element) {
  if (!AS_LIST.has(name)) return viewerText(element).trim();
  const nodes = viewerNodes(element);
  if (!nodes.length) return null;
  const [first] = nodes;
  if (typeof first === "string" || isSection(first) || !LISTS_AS_WRITTEN.has(written(first))) return [];
  return viewerNodes(first).filter((node) => typeof node !== "string" && !isSection(node) && written(node) === "rdf:li").map((node) => viewerText(node).trim());
}

/**
 * The statements of an XMP packet.
 * @param {Uint8Array} bytes  the packet as stored in the metadata stream (after its filters)
 * @returns {string[] | null} sorted, each one once; each is JSON of [the properties on the way down, the text
 *          value]. null: the packet cannot be read (an encoding this reader does not know, not well formed, a
 *          DOCTYPE, longer or deeper than the limits)
 */
export function readXmpStatements(bytes) {
  return statementsOf(decodePacket(bytes));
}

/**
 * The statements of a packet in the one reading EVERY viewer shares (NOTES M26): its bytes are strict UTF-8 (a
 * UTF-8 byte order mark is fine; UTF-16 and UTF-32 are not that reading) and well formed for this strict reader.
 * null for anything else: such a packet may say one thing to one viewer and nothing to another.
 * @param {Uint8Array} bytes  the packet as stored in the metadata stream (after its filters)
 * @returns {string[] | null}
 */
export function readPlainXmpStatements(bytes) {
  return statementsOf(decodePacket(bytes, true));
}

function statementsOf(packet) {
  try {
    return statementsWithin(packet);
  } catch (error) {
    // (a packet that asks for more statements than its text allows has none)
    if (error instanceof RangeError) return null;
    throw error;
  }
}

function statementsWithin(packet) {
  const root = packet === null ? null : parseXml(packet.text, packet.encoding);
  if (!root) return null;
  // What pdf.js parses is the text as it rewrites it (octal UTF-16 behind a ">"): where that applies, the viewer's
  // statements are read from the rewritten text, and a packet whose rewritten text is no document has no reading
  // that every viewer shares.
  let seen = root;
  if (packet.text.includes(VIEWER_REWRITES)) {
    const rewritten = asViewerRewrites(packet.text);
    if (rewritten !== packet.text) seen = parseXml(rewritten, packet.encoding);
    if (!seen) return null;
  }
  const out = new Set();
  // What is written down is bounded by the text that was read (see the head of this file): beyond the budget the
  // packet has no statements.
  let budget = Math.max(MIN_STATEMENT_CHARACTERS, STATEMENT_FACTOR * packet.text.length);
  const keep = (statement) => {
    budget -= statement.length;
    if (budget < 0) throw new RangeError("statements");
    out.add(statement);
  };
  const emit = (path, value) => {
    if (!BOOKKEEPING.has(path[0])) keep(JSON.stringify([path, value]));
  };
  const given = new Map();
  /** The path of a property below `path`; one that is given again gets a number (which of them a reader is shown is the reader's choice). */
  const propertyPath = (path, name) => {
    const next = [...path, name];
    const id = JSON.stringify(next);
    const count = given.get(id) || 0;
    given.set(id, count + 1);
    return marked(next, count ? `#again${count}` : "");
  };
  /** Text between the elements of something that holds elements: layout, unless it is more than white space. */
  const strayText = (element, path) => {
    if (!isBlank(element.text)) emit([...path, "#text"], trimmed(element.text));
  };
  let property = null;
  /** What a property element (or one item of its list) holds: a text, a resource, a list, or a structure of fields. */
  const value = (element, path) => {
    let said = false;
    for (const attribute of element.attributes) {
      if (isLanguage(attribute)) continue;
      if (attribute.namespace === RDF && attribute.local === "parseType") continue;
      if (attribute.namespace === RDF && attribute.local === "resource") emit(path, attribute.value);
      else emit(propertyPath(path, key(attribute.namespace, attribute.local)), attribute.value); // a field written as an attribute
      said = true;
    }
    if (!element.children.length) {
      if (!said || !isBlank(element.text)) emit(path, trimmed(element.text));
      return;
    }
    strayText(element, path);
    for (const child of element.children) {
      if (isContainer(child)) {
        strayText(child, path);
        const hasDefault = child.local === "Alt" && child.children.some((item) => isRdf(item, "li") && languageOf(item) === "x-default");
        const languages = new Map(); // how many alternatives of a language came before
        let index = 0;
        for (const item of child.children) {
          if (!isRdf(item, "li")) {
            property(item, path);
            continue;
          }
          if (child.local !== "Alt") value(item, marked(path, index ? `#${index}` : ""));
          else {
            // The alternative a viewer shows by default is the value of the property; another one is known by its
            // language, and a second one of the same language (a second default too) by its place among them.
            const language = languageOf(item);
            const earlier = languages.get(language) || 0;
            languages.set(language, earlier + 1);
            const isDefault = earlier === 0 && (language === "x-default" || (!hasDefault && index === 0));
            const again = earlier ? `#again${earlier}` : "";
            if (isDefault) value(item, path);
            if (language === "x-default") {
              if (earlier) value(item, marked(path, `@x-default${again}`));
            } else if (language) value(item, marked(path, `@${language}${again}`));
            else if (!isDefault) value(item, marked(path, `#${index}`));
          }
          index += 1;
        }
      } else if (isRdf(child, "Description")) description(child, path);
      else property(child, path);
    }
  };
  property = (element, path) => value(element, propertyPath(path, key(element.namespace, element.local)));
  /** rdf:Description: its attributes are properties in their short form, its elements properties in the long one. */
  function description(element, path) {
    for (const attribute of element.attributes) {
      if (isLanguage(attribute)) continue;
      if (attribute.namespace === RDF && attribute.local === "about") continue;
      emit(propertyPath(path, key(attribute.namespace, attribute.local)), attribute.value);
    }
    strayText(element, path);
    for (const child of element.children) property(child, path);
  }
  const walk = (element) => {
    if (isRdf(element, "RDF")) {
      for (const child of element.children) {
        if (isRdf(child, "Description")) description(child, []);
        else property(child, ["#rdf"]);
      }
    } else if (element === root || (element.namespace === META && element.local === "xmpmeta")) {
      // the wrapper: only what it holds counts (its toolkit attribute names the software that wrote the packet)
      for (const attribute of element.attributes) {
        if (key(attribute.namespace, attribute.local) !== TOOLKIT) emit(["#wrapper", key(attribute.namespace, attribute.local)], attribute.value);
      }
      for (const child of element.children) walk(child);
    } else {
      property(element, ["#outside"]); // not RDF: compared for what it is
    }
  };
  walk(root);

  // ---- the same packet as a prefix-keyed viewer reads it (pdf.js): names as written, values in their order -----
  const shown = new Map();
  const note = (view, element, read) => {
    const name = written(element);
    if (!AS_WRITTEN.has(name)) return;
    const id = `${view} ${name}`;
    const index = shown.get(id) || 0;
    shown.set(id, index + 1);
    keep(JSON.stringify([[view, `${name}#${index}`], read(name, element)]));
  };
  // (1) where such a viewer looks: the first node of the packet (the element of the document: nothing else may stand
  //     in front of it for this reader), or the first of its children, when it is written "rdf:RDF"; below it the
  //     children of every "rdf:Description". Each property as pdf.js reads it (viewerValue).
  const first = seen.children[0] || null;
  const rdf = first && (written(first) === "rdf:rdf" ? first : first.children.find((child) => written(child) === "rdf:rdf")) || null;
  if (rdf) {
    for (const block of rdf.children) {
      if (written(block) === "rdf:description") for (const entry of block.children) note("#as-written", entry, viewerValue);
    }
  }
  // (2) and wherever an element of such a name stands at all, for a reader that searches the text for it
  const open = [root];
  while (open.length) {
    const element = open.pop();
    if (element !== root) note("#written-anywhere", element, (name, found) => viewerText(found).trim());
    for (let i = element.children.length - 1; i >= 0; i--) open.push(element.children[i]);
  }
  return [...out].sort();
}

/** True when both packets could be read and say the same. */
export function sameXmpStatements(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
