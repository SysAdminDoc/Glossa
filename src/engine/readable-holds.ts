// Bergamot copies a `var` through without reading it, so a sentence with held inline code is
// translated as if the code were missing: "Drücken Ctrl+C Sie" for "Press Ctrl+C to copy". A
// `span` it reads as part of the sentence and places by word alignment, which gives "Drücken Sie
// Strg+C" instead. The catch is that the engine is free to translate or split what is inside a span,
// and from English into Japanese or Chinese it sometimes wraps half the sentence in it or leaves it
// empty with the term outside (measured 2026-12-24 on es, de, ja and zh: 20 of 20 sentences kept the
// var intact, 12 of 20 kept the span intact, and every intact span read better).
//
// The segmenter marks the holds worth reading (short inline code and kept glossary terms with space
// around them). They go to the engine as spans, and an answer is kept only when every one came back
// once, holding exactly its term, with the term nowhere else in the sentence. Anything else is
// translated again the old way. The unit puts its holds back from the page by number, so the span's
// content never reaches the page either way.

export const READ_ATTRIBUTE = "data-glossa-read";

const PLACEHOLDER = /<var\b([^>]*)>([^<]*)<\/var>/g;
const HOLD_NUMBER = /\bdata-glossa-hold="(\d+)"/;
const READ_MARK = new RegExp(`\\s${READ_ATTRIBUTE}(="")?(?=[\\s>]|$)`);

export interface ReadableFragment {
  html: string;
  // Hold number to the term its span has to come back with.
  terms: Map<string, string>;
}

// The fragment with its readable holds as spans, or null when it has none.
export function readableFragment(fragment: string): ReadableFragment | null {
  if (!fragment.includes(READ_ATTRIBUTE)) return null;
  const terms = new Map<string, string>();
  const html = fragment.replace(PLACEHOLDER, (whole: string, attributes: string, body: string) => {
    const hold = HOLD_NUMBER.exec(attributes)?.[1];
    const term = normalized(body);
    if (hold === undefined || !READ_MARK.test(attributes) || terms.has(hold) || term === "") return whole;
    terms.set(hold, term);
    return `<span${attributes}>${body}</span>`;
  });
  return terms.size > 0 ? { html, terms } : null;
}

// The engine's answer with the spans turned back into placeholders, or null when it can't be trusted.
export function acceptReadable(output: string, terms: Map<string, string>): string | null {
  let rest = output;
  let accepted = output;
  for (const [hold, term] of terms) {
    const opening = new RegExp(`<span\\b[^>]*\\bdata-glossa-hold="${hold}"[^>]*>`, "g");
    if ((output.match(opening) ?? []).length !== 1) return null;
    const element = new RegExp(`<span\\b([^>]*\\bdata-glossa-hold="${hold}"[^>]*)>([^<]*)</span>`);
    const found = element.exec(output);
    if (!found || normalized(found[2] ?? "") !== term) return null;
    rest = rest.replace(found[0], " ");
    // A function, so a `$` in the term is never read as a replacement pattern.
    accepted = accepted.replace(found[0], () => `<var${found[1]}>${found[2]}</var>`);
  }
  const outside = normalized(rest.replace(/<[^>]*>/g, " ")).toLowerCase();
  for (const term of terms.values()) {
    if (repeats(outside, term.toLowerCase())) return null;
  }
  return accepted;
}

// Whether the term turns up in the rest of the sentence as a word of its own. "x" inside "max" is
// not the variable x again, but "Ctrl+C" glued to Japanese text is still Ctrl+C.
const ASCII_WORD = /[a-z0-9]/;
function repeats(text: string, term: string): boolean {
  for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + 1)) {
    const before = text.charAt(at - 1);
    const after = text.charAt(at + term.length);
    const joinedBefore = ASCII_WORD.test(term.charAt(0)) && ASCII_WORD.test(before);
    const joinedAfter = ASCII_WORD.test(term.charAt(term.length - 1)) && ASCII_WORD.test(after);
    if (!joinedBefore && !joinedAfter) return true;
  }
  return false;
}

function normalized(html: string): string {
  return html
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}
