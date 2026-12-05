// engine/sign pdfScan.js: ONE TOKEN, TWO READERS (fix round 6, NOTES M34.4). The scanner knows how pdf.js reads a
// name, a number and the text of a string, next to how the PDF library reads them. Those readings are ports of
// pdf.js (Lexer.getName, Lexer.getNumber, Lexer.getString, Lexer.getHexString, stringToPDFString), and a port is
// worth what it was checked against: here every port is asked the same tokens as PDF.JS ITSELF. The document
// information is the place where pdf.js hands back what it parsed without making anything of it: the keys it does
// not know come back as it read them (names), and so do their values (numbers as numbers, strings as text).
import test from "node:test";
import assert from "node:assert/strict";
import {
  hexAsViewer, libraryNameOf, literalAsViewer, nameTextOf, numberSaysTwoThings, numbersDisagree, parseObject, textAsViewer, viewerNameOf, viewerNumberAt
} from "../src/pages/pdfEditor/engine/sign/pdfScan.js";
import { closePdf, openPdf, pdfLib } from "./helpers/pdfTestKit.mjs";
import { fromLatin1 } from "./helpers/pdfSignKit.mjs";

const { PDFContext, PDFObjectParser } = pdfLib;
const BACKSLASH = String.fromCharCode(0x5c);
const scan = (text) => parseObject(fromLatin1(text), 0);
const library = (text) => PDFObjectParser.forBytes(fromLatin1(text), PDFContext.create()).parseObject();

/** A one-page file whose document information is the given dictionary body (typed by hand, bytes as characters). */
function fileWithInfo(entries) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>", `<<\n${entries}\n>>`];
  let text = "%PDF-1.7\n";
  const offsets = objects.map((object, index) => {
    const at = text.length;
    text += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const xref = text.length;
  text += `xref\n0 5\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 5 /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return fromLatin1(text);
}
/** What pdf.js hands back for the keys of the document information it does not know: Map(key -> value), or null when it reads no dictionary. */
async function customOf(bytes) {
  const doc = await openPdf(bytes);
  try {
    const { info } = await doc.getMetadata();
    if (!info || !info.Custom) return null;
    return info.Custom instanceof Map ? info.Custom : new Map(Object.entries(info.Custom));
  } finally {
    await closePdf(doc);
  }
}
/** A small generator of the same "random" tokens in every run. */
function generator(seed) {
  let state = seed >>> 0;
  return (below) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 4294967296) * below);
  };
}
const fuzz = (alphabet, count, maxLength, seed) => {
  const next = generator(seed);
  const out = new Set();
  while (out.size < count) {
    let token = "";
    for (let length = 1 + next(maxLength); length > 0; length--) token += alphabet[next(alphabet.length)];
    out.add(token);
  }
  return [...out];
};

// ---------------------------------------------------------------------------------------------------------------
// numbers

const ZEROS = (count) => "0".repeat(count);
const NUMBERS = [
  "0", "7", "-7", "+7", "007", "1.5", "-.5", ".5", "5.", "+.5", "-0", "0.0000", "--5", "-\n5", "-\r\n\n5", "+\n5", "5-3", "5--3", "1-", "1.2.3", "1..5", "1.-5", "-", "+", ".", "-.", "+.",
  ...[1, 5, 15, 16, 17, 20, 22, 23, 24, 30, 40].flatMap((zeros) => [`3.${ZEROS(zeros)}`, `15.${ZEROS(zeros)}`, `612.${ZEROS(zeros)}`, `0.${ZEROS(zeros)}1`]),
  "0.30000000000000004", "0.1234567890123456789012345", "90.30000000000000004", "130.12345678901234567", "12345678901234567890", "9007199254740993", "4294967296", `1${ZEROS(30)}`, `1${ZEROS(400)}`,
  "2147483648.0", "1e5", "0x10", "12.5e3"
];

test("two readers, numbers: the port reads every spelling as pdf.js itself reads it (its signs, the line ends behind a sign, a minus in the middle, a second point, no digit at all)", async () => {
  // (a token of the fuzz may hold several numbers for pdf.js: it is kept when pdf.js reads every one of them)
  const readsAll = (token) => {
    const bytes = fromLatin1(`${token} `);
    for (let at = 0; at < token.length;) {
      if (bytes[at] === 10) at += 1;
      else {
        const seen = viewerNumberAt(bytes, at);
        if (!seen || seen.end === at) return false;
        at = seen.end;
      }
    }
    return token.trim().length > 0;
  };
  const tokens = [...NUMBERS, ...fuzz("0123456789.+-\n", 700, 12, 6).filter(readsAll)];
  const custom = await customOf(fileWithInfo(tokens.map((token, index) => `/N${index} ${token} `).join("\n")));
  assert.ok(custom, "pdf.js reads the dictionary");
  let different = 0;
  tokens.forEach((token, index) => {
    // (the first number of the token: line ends in front of it are white space)
    const seen = viewerNumberAt(fromLatin1(`${token} `), token.length - token.trimStart().length);
    assert.ok(seen, `${JSON.stringify(token)}: the port reads a number`);
    assert.ok(Object.is(custom.get(`N${index}`), seen.value), `${JSON.stringify(token)}: pdf.js ${custom.get(`N${index}`)}, the port ${seen.value}`);
    if (!Object.is(seen.value, Number(token))) different += 1;
  });
  assert.ok(different > 40, `spellings that the library and pdf.js read as two numbers were among them (${different})`);
  // where pdf.js gives up ("Invalid number"), it reads no document information at all, and the port says so
  for (const token of ["+-5", "..5", "-x", ".-5", "-\n/A"]) {
    assert.equal(viewerNumberAt(fromLatin1(`${token} `), 0), null, JSON.stringify(token));
    assert.equal(await customOf(fileWithInfo(`/Before 1 /N ${token} /After 2`)), null, `${JSON.stringify(token)}: pdf.js gives the dictionary up`);
  }
});

test("two readers, numbers: two readings differ in a way that matters when one is an integer and the other is not, when both are integers and differ, when one is no finite number, or beyond one part in 10^9; the last bits of a long spelling do not matter", () => {
  assert.equal(numbersDisagree(3, 3), false);
  assert.equal(numbersDisagree(3, 3.0000000000000004), true, "an integer against no integer");
  assert.equal(numbersDisagree(12345678901234567000, 12345678901234570000), true, "two integers");
  assert.equal(numbersDisagree(1e300, Infinity), true);
  assert.equal(numbersDisagree(NaN, 5), true);
  assert.equal(numbersDisagree(0.30000000000000004, 0.3), false, "the last bits of a real number");
  assert.equal(numbersDisagree(1.5, 1.5 + 1e-12), false);
  assert.equal(numbersDisagree(1.5, 1.5000001), true, "more than one part in 10^9");
  assert.equal(numbersDisagree(-0.5, 0.5), true);
  const says = (token) => {
    const bytes = fromLatin1(`${token} `);
    return numberSaysTwoThings(bytes, 0, token.length, Number(token));
  };
  // the member the coordinator showed, and its neighbours
  assert.equal(says(`3.${ZEROS(23)}`), true, "3 for the library, 3.0000000000000004 for pdf.js");
  assert.equal(says(`15.${ZEROS(23)}`), true);
  assert.equal(says(`3.${ZEROS(22)}`), false, "22 zeros are still exact for both");
  // (twenty digits: neither reader holds every digit; whether they round to the same integer decides)
  assert.equal(says("12345678901234567890"), numbersDisagree(Number("12345678901234567890"), viewerNumberAt(fromLatin1("12345678901234567890 "), 0).value));
  assert.equal(says("123456789012345"), false, "fifteen digits are exact for both");
  assert.equal(says(`1${ZEROS(400)}`), true, "no finite number");
  for (const honest of ["0", "612", "-7", "+7", "0.5", ".5", "5.", "595.276", "841.89", "0.30000000000000004", "90.30000000000000004", "130.12345678901234567", "1.00000000000000000000", "0.000000000000000000001"]) {
    assert.equal(says(honest), false, honest);
  }
  // what the scanner makes of it: the object says two things, like a key given twice
  assert.equal(scan(`<< /F 3.${ZEROS(23)} >>`).conflict, true);
  assert.equal(scan(`[ 1 [ 2 3.${ZEROS(23)} ] ]`).conflict, true);
  assert.equal(scan(`3.${ZEROS(23)}`).conflict, true);
  assert.equal(scan("<< /Rect [10.000000000000002 90.30000000000000004 290.1 130.12345678901234567] /F 4 /W 0.5 >>").conflict, undefined);
  // tokens pdf.js cuts elsewhere than the scanner: "5-3" is 53 for pdf.js, "-" and a line end belong to the next number
  assert.equal(scan("[5-3]").conflict, true);
  assert.equal(scan("[7 --5]").conflict, true);
  // a reference whose object number is spelled so that the readers take two numbers
  assert.equal(scan("[12 0 R]").conflict, undefined);
  assert.equal(scan(`[9007199254740993${ZEROS(4)} 0 R]`).items[0].type, "ref");
});

// ---------------------------------------------------------------------------------------------------------------
// names

const NAMES = [
  "Plain", "A#20B", "Cont#65nts", "N#2fM", "A#2", "K#4z", "B#", "C#g1", "X#2331", "X#2332", "X#233a", "Co#236Etents", "X#1#6c", "X#231#236c", "X#231l", "X##41", "X#23#2341", "X#", "X##", "X###",
  "X#4#", "X#4#4", "X#4#41", "X#g#41", "X#2#3#4", "#41", "#4", "#", "##", "a#3Ab#3ac", "X#23", "X#2323", "X#232323", "X#00Y", "X#7e", "X#7E#7e"
];

test("two readers, names: the port reads every name token as pdf.js itself reads it, and the library's name is known from the same token", async () => {
  const tokens = [...NAMES, ...fuzz(["#", "#", "2", "3", "4", "1", "A", "c", "g", "6", "l"], 500, 9, 11)];
  const custom = await customOf(fileWithInfo(tokens.map((token, index) => `/K${index}_${token} ${index}`).join("\n")));
  assert.ok(custom, "pdf.js reads the dictionary");
  const byValue = new Map([...custom].map(([key, value]) => [value, key]));
  let different = 0;
  tokens.forEach((token, index) => {
    const raw = `K${index}_${token}`;
    assert.equal(viewerNameOf(raw), byValue.get(index), `/${raw}: pdf.js reads ${JSON.stringify(byValue.get(index))}`);
    const [[key]] = library(`<< /${raw} 1 >>`).entries();
    assert.equal(libraryNameOf(raw), nameTextOf(key), `/${raw}: the library reads ${JSON.stringify(nameTextOf(key))}`);
    // ... and the scanner says so: the name as pdf.js reads it, and a conflict exactly when the library reads another
    const node = scan(`<< /${raw} 1 >>`);
    assert.deepEqual([...node.entries.keys()], [viewerNameOf(raw)]);
    assert.equal(node.conflict === true, viewerNameOf(raw) !== libraryNameOf(raw), `/${raw}`);
    if (node.conflict) {
      different += 1;
      assert.equal(node.renamed.get(viewerNameOf(raw)), libraryNameOf(raw));
    }
  });
  assert.ok(different > 20, `names the two readers read differently were among them (${different})`);
});

test("two readers, names: a name that is another name for the library says two things wherever it stands, as a key or as a value; a name every reader decodes the same way does not", () => {
  // the members that were shown: a value (attack 6a), an escape that is cut short (review 6)
  assert.deepEqual([viewerNameOf("X#2331"), libraryNameOf("X#2331")], ["X#31", "X1"]);
  assert.deepEqual([viewerNameOf("X#1#6c"), libraryNameOf("X#1#6c")], ["X#1#6c", "X#1l"]);
  assert.deepEqual([viewerNameOf("X#231#236c"), libraryNameOf("X#231#236c")], ["X#1#6c", "X#1#6c"]);
  assert.deepEqual([viewerNameOf("X##41"), libraryNameOf("X##41")], ["X##41", "X#A"]);
  const value = scan("<< /AS /X#2331 >>");
  assert.equal(value.conflict, true);
  assert.deepEqual([value.entries.get("AS").value, value.entries.get("AS").library], ["X#31", "X1"]);
  assert.equal(scan("[ /X#2331 ]").conflict, true);
  assert.equal(scan("/X#2331").conflict, true);
  // one key twice for pdf.js, two keys for the library: pdf.js's keys are the ones the dictionary is keyed by
  const twice = scan("<< /X#231#236c 11 0 R /X#1#6c 10 0 R >>");
  assert.deepEqual([[...twice.entries.keys()], twice.conflict, twice.others.length], [["X#1#6c"], true, 1]);
  // honest names
  for (const honest of ["<< /Type /Page /Font#20Name /Arial#2CBold /A#28b#29 1 >>", "<< /BaseFont /ABCDEF+Times#20New#20Roman >>", "/Name#23Sharp", "<< /#41 1 /B#42 2 >>"]) {
    assert.equal(scan(honest).conflict, undefined, honest);
  }
  // a name cut off by the end of the data: pdf.js reads the character behind the end into it
  assert.equal(viewerNameOf("A#", true), `A#${String.fromCharCode(0xffff)}`);
  assert.equal(viewerNameOf("A#4", true), `A#4${String.fromCharCode(0xffff)}`);
  assert.equal(scan("/A#4").conflict, true);
  // a long name: the text of a name object is read without spreading it over the stack (PDFName.decodeText throws there)
  const long = library(`/${"A".repeat(200000)}`);
  assert.equal(nameTextOf(long).length, 200000);
  assert.throws(() => long.decodeText(), RangeError);
});

// ---------------------------------------------------------------------------------------------------------------
// the text of a string

test("two readers, strings: the port shows the text pdf.js itself shows for every literal and hexadecimal string (octal escapes up to 777, line continuations, both byte order marks, UTF-8, language tags, every byte of the table)", async () => {
  const octal = (code) => `${BACKSLASH}${code.toString(8).padStart(3, "0")}`;
  const literals = [];
  for (let code = 0; code < 512; code++) literals.push(`A${octal(code)}B`);
  for (let code = 0; code < 256; code++) if (![0x28, 0x29, 0x5c].includes(code)) literals.push(`a${String.fromCharCode(code)}b`);
  literals.push(
    "", "plain", "a(b(c)d)e", `a${BACKSLASH}(b${BACKSLASH})c${BACKSLASH}${BACKSLASH}d`, `n${BACKSLASH}nr${BACKSLASH}rt${BACKSLASH}tb${BACKSLASH}bf${BACKSLASH}fx${BACKSLASH}xq`,
    `cr${BACKSLASH}\rX`, `lf${BACKSLASH}\nX`, `crlf${BACKSLASH}\r\nX`, `lfcr${BACKSLASH}\n\rX`, `PAID 9000${BACKSLASH}\r\n USD`, "raw\rcr", "raw\r\ncrlf",
    `${BACKSLASH}0619`, `${BACKSLASH}18`, `${BACKSLASH}7`, `${BACKSLASH}778`, `${BACKSLASH}4711`, `PAID ${BACKSLASH}471000 USD`, `${BACKSLASH}400${BACKSLASH}777`,
    // byte order marks: UTF-16 of both kinds (also with an odd byte, and with half a surrogate pair), UTF-8 (also one that is none)
    `${octal(0xfe)}${octal(0xff)}${octal(0)}A${octal(1)}${octal(0x52)}`, `${octal(0xfe)}${octal(0xff)}${octal(0)}A${octal(0)}`, `${octal(0xfe)}${octal(0xff)}${octal(0xd8)}${octal(0)}${octal(0)}A`,
    `${octal(0xff)}${octal(0xfe)}A${octal(0)}${octal(0x52)}${octal(1)}`, `${octal(0xff)}${octal(0xfe)}A${octal(0)}B`,
    `${octal(0xef)}${octal(0xbb)}${octal(0xbf)}caf${octal(0xc3)}${octal(0xa9)}`, `${octal(0xef)}${octal(0xbb)}${octal(0xbf)}bad${octal(0xc3)}z`, `${octal(0xef)}${octal(0xbb)}x`, `${octal(0xfe)}x`, `${octal(0xff)}`,
    `${octal(0xef)}${octal(0xbb)}${octal(0xbf)}tag${octal(0x1b)}en${octal(0x1b)}ged`, `${octal(0xfe)}${octal(0xff)}${octal(0)}A${octal(0)}${octal(0x1b)}${octal(0)}e${octal(0)}${octal(0x1b)}${octal(0)}B`,
    // language tags in PDFDocEncoding: what stands between two ESC characters is left out, also when the second is missing
    `tag${octal(0x1b)}en-US${octal(0x1b)}ged`, `open${octal(0x1b)}end`, `${octal(0x1b)}${octal(0x1b)}two`, `one${octal(0x1b)}`
  );
  const hexes = ["", "48656C6C6F", "48 65\n6c 6C 6f", "4865 6", "48zz65", "g", "4g8", "FEFF00410152", "feff0041015", "EFBBBF636166C3A9", "8081 9F A0 AD 7F 16 17"];
  const entries = [...literals.map((inner, index) => `/S${index} (${inner})`), ...hexes.map((inner, index) => `/H${index} <${inner}>`)];
  const custom = await customOf(fileWithInfo(entries.join("\n")));
  assert.ok(custom, "pdf.js reads the dictionary");
  let different = 0;
  literals.forEach((inner, index) => {
    const shown = textAsViewer(literalAsViewer(inner));
    assert.equal(shown, custom.get(`S${index}`), `(${JSON.stringify(inner)}): pdf.js shows ${JSON.stringify(custom.get(`S${index}`))}`);
    let read = null;
    try {
      read = library(`(${inner})`).decodeText();
    } catch {
      /* the library does not decode it */
    }
    if (read !== shown) different += 1;
  });
  hexes.forEach((inner, index) => {
    assert.equal(textAsViewer(hexAsViewer(inner)), custom.get(`H${index}`), `<${inner}>: pdf.js shows ${JSON.stringify(custom.get(`H${index}`))}`);
  });
  assert.ok(different > 250, `strings the library decodes to another text than pdf.js were among them (${different})`);
});
