// Turns a live DOM into translation units. A unit is either an element whose children are all
// inline (a paragraph, a list item, a heading, a table cell) or a bare text node sitting next to
// block children. Splitting at block boundaries rather than at every inline element is what keeps
// sentences intact through links and emphasis; Bergamot's HTML mode carries the inline tags
// through the translation.

import { isSpacedWordChar, type Glossary } from "../shared/glossary.ts";
import { READ_ATTRIBUTE } from "../engine/readable-holds.ts";

export const UNIT_ATTRIBUTE = "data-glossa-unit";
export const TRANSLATION_CLASS = "glossa-t";
export const TRANSLATION_TAG = "GLOSSA-TRANSLATION";

export type Segment =
  // `local` marks a unit that is nothing but glossary terms, at least one with a translation of its
  // own: its html is already its answer, and it never goes to the engine, which has no text to
  // translate in it.
  | { kind: "element"; element: Element; html: string; text: string; holds: Hold[]; lang: string | null; local?: boolean }
  | { kind: "text"; node: Text; text: string; lang: string | null }
  // An attribute a user can read: a tooltip, a placeholder, the text an image stands in for.
  | { kind: "attribute"; element: Element; attribute: string; text: string; lang: string | null }
  // An element whose plain text is the whole of it: an <option>, or the document's <title>.
  | { kind: "label"; element: Element; text: string; lang: string | null };

// What a placeholder stands for: an inline element the page marked as untranslatable, or a run of
// text inside a sentence (a URL, an address, a reference number) that has to come back unchanged.
// What a placeholder stands for: an untranslatable element, a protected run inside one text node,
// or a protected run the page split across inline tags, held as the fragment of nodes it touches.
export type Hold = Element | Text | DocumentFragment;

// Inline elements whose contents must be preserved verbatim.
// Bergamot can drop their contents in HTML translation mode, so these elements,
// along with translate="no" and .notranslate, are replaced with placeholders.
// The renderer restores the original elements after translation.
// Footnote and citation markers are held too. Sent as markup, MediaWiki's `[1]` (a `sup` holding
// a link and two bracket spans) gave the engine places to put prose, and Wikipedia's nowrap
// superscripts then filled with translated sentences (issue #5).
export const NOTE_MARKER_SELECTOR = 'sup.reference, sup.mw-ref, [role="doc-noteref" i]';
// Also held whole: rendered mathematics (MathJax, KaTeX, MathML), which the engine would rewrite
// (`b²` came back as `b2`, TWP #704), and icon fonts, whose "text" is a ligature naming the glyph
// (`search`, `open_in_new`): translated, it is a different word and no icon at all. Google Maps
// sets its glyphs in `.google-symbols`.
const NON_TEXT_SELECTOR =
  'mjx-container, .MathJax, .katex, math, [class*="material-icons"], [class*="material-symbols"], .google-symbols';
const HOLD_SELECTOR = `code, kbd, samp, var, [translate="no" i], .notranslate, ${NOTE_MARKER_SELECTOR}, ${NON_TEXT_SELECTOR}`;
export const HOLD_ATTRIBUTE = "data-glossa-hold";

// Every element inside a unit is numbered before the unit is sent. The engine carries data-*
// attributes through untouched, so the translation comes back saying which of the page's own
// elements each piece belongs to, and replace mode can put the text into those elements rather
// than into copies of them. A copy looks identical and behaves differently: its click handlers,
// its framework bindings and its focus are all gone. Firefox does the same thing with
// data-moz-translations-id.
export const ID_ATTRIBUTE = "data-glossa-id";

// Elements whose contents are never translated, either because the text is not prose or because
// changing it would break the page.
const SKIP_TAGS = new Set([
  "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "INPUT", "SELECT", "OPTION", "OPTGROUP",
  "CODE", "PRE", "KBD", "SAMP", "VAR", "MATH", "SVG", "CANVAS", "VIDEO", "AUDIO", "IFRAME", "OBJECT",
  "EMBED", "HEAD", "TITLE", "META", "LINK", "BASE", "PARAM", "SOURCE", "TRACK", "WBR", "PROGRESS", "METER",
  TRANSLATION_TAG
]);

// Tags that start a new block. Any element with one of these as a direct child is a container,
// not a unit. Presentation-driven blocks (a span styled display:block) are caught by the fallback
// check on the computed style for large containers only, to keep the walk cheap.
const BLOCK_TAGS = new Set([
  "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "BODY", "CAPTION", "CENTER", "COL", "COLGROUP", "DD",
  "DETAILS", "DIALOG", "DIR", "DIV", "DL", "DT", "FIELDSET", "FIGCAPTION", "FIGURE", "FOOTER", "FORM",
  "FRAMESET", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HGROUP", "HR", "HTML", "LEGEND", "LI",
  "MAIN", "MENU", "NAV", "OL", "P", "SECTION", "SUMMARY", "TABLE", "TBODY", "TD", "TFOOT", "TH", "THEAD",
  "TR", "UL", "PRE", "IFRAME", "CANVAS", "VIDEO", "AUDIO", "SVG"
]);

// Replaced or inline-by-default elements. They appear in BLOCK_TAGS because a direct child of that
// kind splits a unit, but an icon buried inside a link must not turn the paragraph around it into a
// container, so the deep search below ignores them.
const INLINE_BY_DEFAULT = new Set(["SVG", "CANVAS", "VIDEO", "AUDIO", "IFRAME", "COL", "COLGROUP"]);

const BLOCK_SELECTOR = Array.from(BLOCK_TAGS)
  .filter((tag) => !INLINE_BY_DEFAULT.has(tag))
  .map((tag) => tag.toLowerCase())
  .join(",");

// Units in these tags read as paragraphs and get the bilingual (translation below) treatment.
export const PARAGRAPH_TAGS = new Set([
  "P", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "DD", "DT", "FIGCAPTION", "SUMMARY",
  "CAPTION", "ADDRESS", "ARTICLE", "SECTION", "DIV", "TD", "TH"
]);

const LETTER = /\p{L}/u;

// What Firefox translates, and where. Anything not on this list is left alone: `value` on a text
// input is what the user typed, `alt` on a spacer is empty, and `title` on a link to a file is
// often a path. Taken from TRANSLATABLE_ATTRIBUTES in translations-document.sys.mjs.
const ARIA_TEXT_ATTRIBUTES = [
  "aria-label",
  "aria-description",
  "aria-placeholder",
  "aria-roledescription",
  "aria-valuetext",
  "aria-braillelabel",
  "aria-brailleroledescription",
  "aria-colindextext",
  "aria-rowindextext"
];

// `selector` says the same as `applies`, for the browser to find candidates with: an element it
// matches that `applies` turns down would be asked about again on every pass.
const TRANSLATABLE_ATTRIBUTES: Array<{ attribute: string; selector: string; applies: (element: Element) => boolean }> = [
  { attribute: "title", selector: "[title]", applies: () => true },
  {
    attribute: "alt",
    selector: "area[alt], img[alt], image[alt], input[alt]",
    applies: (element) => ["AREA", "IMG", "IMAGE", "INPUT"].includes(element.tagName)
  },
  {
    attribute: "placeholder",
    selector: "input[placeholder], textarea[placeholder]",
    applies: (element) => ["INPUT", "TEXTAREA"].includes(element.tagName)
  },
  {
    // Only on a button that submits nothing. A submit button's value is both its label and the
    // value the form posts, and a server that branches on it would see a different answer.
    attribute: "value",
    selector: 'input[type="button" i][value], input[type="reset" i][value]',
    applies: (element) =>
      element.tagName === "INPUT" && ["button", "reset"].includes((element.getAttribute("type") ?? "").toLowerCase())
  },
  // The visible label of a group of options, and of an option that carries one.
  {
    attribute: "label",
    selector: "optgroup[label], option[label]",
    applies: (element) => element.tagName === "OPTGROUP" || element.tagName === "OPTION"
  },
  ...ARIA_TEXT_ATTRIBUTES.map((attribute) => ({ attribute, selector: `[${attribute}]`, applies: () => true }))
];

export interface SegmentOptions {
  skipFormFields: boolean;
  // The user's glossary. Its terms are held like a url: the engine never sees them, and they come
  // back as written or as the user's own translation.
  glossary?: Glossary | null;
  // Attributes and labels are collected unless this is explicitly false. Used by the selection
  // path, which is about the text a user highlighted and nothing around it.
  attributes?: boolean;
  // Candidates passed over because they are not rendered yet (a `hidden` attribute, display:none,
  // a closed `<details>`). They are collected here so the observer can re-check exactly those
  // elements when a class or style changes instead of walking the page again.
  deferred?: Set<Element>;
  // The reader clicked "Translate anyway" on a page that opts out as a whole (isProtected).
  overridePageOptOut?: boolean;
}

export function collectSegments(root: Node, options: SegmentOptions): Segment[] {
  const out: Segment[] = [];
  walk(root, out, options);
  // Attributes are a separate pass over the whole subtree. The unit walk stops at the first block
  // that is a unit, and the placeholder of an input inside that block still has to be found.
  if (options.attributes !== false) collectReadableAttributes(root, out, options);
  return out;
}

// Same walk, but starting from a list of nodes (the added nodes of a mutation record), so the
// nodes themselves can become units rather than only their children.
export function collectFromNodes(nodes: Node[], options: SegmentOptions): Segment[] {
  const out: Segment[] = [];
  visit(nodes, out, options);
  if (options.attributes !== false) {
    for (const node of nodes) collectReadableAttributes(node, out, options);
  }
  return out;
}

function walk(root: Node, out: Segment[], options: SegmentOptions): void {
  visit(Array.from(root.childNodes), out, options);
}

function visit(children: Node[], out: Segment[], options: SegmentOptions): void {
  for (const child of children) {
    if (child.nodeType === Node.TEXT_NODE) {
      const text = child as Text;
      if (LETTER.test(text.data) && !isMarkedText(text)) {
        out.push({ kind: "text", node: text, text: text.data, lang: effectiveLang(text.parentElement) });
      }
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const element = child as Element;
    if (shouldSkip(element, options)) {
      if ((element as HTMLElement).hidden) options.deferred?.add(element);
      // A protected region can hand parts of itself back, and those are the page's to translate.
      else if (isProtected(element, options)) visit(takenBack(element), out, options);
      continue;
    }

    const shadow = shadowRootOf(element);
    if (shadow) {
      walk(shadow, out, options);
    }
    if (isContainer(element)) {
      walk(element, out, options);
      continue;
    }
    const text = unitText(element);
    if (!LETTER.test(text)) continue;
    if (!isRenderable(element)) {
      options.deferred?.add(element);
      continue;
    }
    const { html, holds, replaced } = serializeUnit(element, options.glossary);
    // A block that is nothing but a url or a reference number has no prose left once the
    // placeholders are in; sending it wastes a round trip and risks the engine rewriting it.
    // A table header that is just a glossary term with a translation still gets the translation.
    if (holds.length > 0 && !LETTER.test(textOutsideHolds(html))) {
      if (replaced) out.push({ kind: "element", element, html, text, holds, lang: effectiveLang(element), local: true });
      continue;
    }
    out.push({ kind: "element", element, html, text, holds, lang: effectiveLang(element) });
  }
}

// Every element under this root that carries something a person reads. Elements the page marked as
// untranslatable are skipped whole, and so is anything already translated.
function collectReadableAttributes(root: Node, out: Segment[], options: SegmentOptions): void {
  // A text node has no attributes and no descendants. It arrives here from the observer, which
  // queues raw text nodes, and asking it for querySelectorAll used to throw and take the whole
  // flush with it: the stale units it had already dropped records for were then unrestorable.
  const scope =
    root.nodeType === Node.ELEMENT_NODE
      ? (root as Element)
      : root.nodeType === Node.DOCUMENT_NODE || root.nodeType === Node.DOCUMENT_FRAGMENT_NODE
        ? (root as Document | DocumentFragment)
        : null;
  if (!scope) return;
  const self = root.nodeType === Node.ELEMENT_NODE ? [root as Element] : [];

  // The browser finds the elements that still carry something to translate. Asking every element
  // about every attribute cost a dozen calls apiece, and a page that toggles `hidden` on a large
  // wrapper paid all of it again on every flush although everything in there was already done.
  const candidates = [...self.filter((element) => element.matches(UNTRANSLATED_SELECTOR)), ...scope.querySelectorAll(UNTRANSLATED_SELECTOR)];
  for (const element of candidates) {
    // Anything inside our own output, or inside a block already translated, is not source text.
    // The `title` a replace-mode unit carries is the original this extension parked there, and
    // translating that is how the show-original-on-hover feature quietly disappears.
    if (element.closest(SKIP_ATTRIBUTE_SCOPE)) continue;
    if (isProtected(element, options)) continue;
    if (options.skipFormFields && (element as HTMLElement).isContentEditable) continue;
    collectAttributes(element, out);
    if (element.tagName !== "OPTION" && element.tagName !== "TITLE") continue;
    // A datalist option is a suggestion the browser inserts by value, so translating its text
    // changes what gets typed into the field rather than what the user reads.
    if (element.tagName === "OPTION" && element.closest("datalist")) continue;
    // Here for an attribute of its own, its text already done.
    if (element.hasAttribute(LABEL_MARKER)) continue;
    const label = (element.textContent ?? "").trim();
    if (!label || !LETTER.test(label)) continue;
    out.push({ kind: "label", element, text: label, lang: effectiveLang(element) });
  }
  // A shadow root is part of the page too, and querySelectorAll does not cross into one. Only a
  // host can have one, which a look at the tag settles before anything is asked.
  for (const element of [...self, ...scope.querySelectorAll("*")]) {
    const shadow = shadowRootOf(element);
    if (!shadow || element.closest(SKIP_ATTRIBUTE_SCOPE) || isProtected(element, options)) continue;
    if (options.skipFormFields && (element as HTMLElement).isContentEditable) continue;
    collectReadableAttributes(shadow, out, options);
  }
}

// Subtrees the attribute pass never enters. Everything here is either Glossa's own output or a
// block it has already been through.
const SKIP_ATTRIBUTE_SCOPE = `${TRANSLATION_TAG.toLowerCase()}, .${TRANSLATION_CLASS}, [${UNIT_ATTRIBUTE}], [hidden]`;

export const LABEL_MARKER = "data-glossa-label";

// Every attribute marker plus the label marker, as a selector. Restoring sweeps these rather than
// trusting its own records: an element cloned by the page after translation carries the marker into
// the copy, where no record has ever heard of it.
export const MARKER_SELECTOR = [
  ...new Set(TRANSLATABLE_ATTRIBUTES.map(({ attribute }) => `[${attributeMarker(attribute)}]`)),
  `[${LABEL_MARKER}]`
].join(", ");

// An element with an attribute still to translate, or a label (an <option>, the <title>) not yet
// done, as a selector. A done attribute carries its marker, which is how the browser leaves it out.
const UNTRANSLATED_SELECTOR = [
  ...TRANSLATABLE_ATTRIBUTES.flatMap(({ attribute, selector }) =>
    selector.split(",").map((part) => `${part.trim()}:not([${attributeMarker(attribute)}])`)
  ),
  `option:not([${LABEL_MARKER}])`,
  `title:not([${LABEL_MARKER}])`
].join(", ");

// Every attribute name Glossa can translate, for an observer that has to notice a page rewriting one.
export const READABLE_ATTRIBUTES: readonly string[] = [
  ...new Set(TRANSLATABLE_ATTRIBUTES.map(({ attribute }) => attribute))
];

// One attribute the page just set, judged by the same rules as the full pass. It does not skip
// elements inside a translated block, because the page rewriting a tooltip in there is exactly the
// case this exists for, and the full pass would never look.
export function attributeSegment(element: Element, attribute: string, options: SegmentOptions): Segment | null {
  if (!TRANSLATABLE_ATTRIBUTES.some((entry) => entry.attribute === attribute && entry.applies(element))) return null;
  if (element.closest(`${TRANSLATION_TAG.toLowerCase()}, .${TRANSLATION_CLASS}`)) return null;
  if (isProtected(element, options)) return null;
  if (options.skipFormFields && (element as HTMLElement).isContentEditable) return null;
  if (element.hasAttribute(attributeMarker(attribute))) return null;
  const text = element.getAttribute(attribute)?.trim() ?? "";
  if (text.length < 2 || !LETTER.test(text)) return null;
  return { kind: "attribute", element, attribute, text, lang: effectiveLang(element) };
}

function collectAttributes(element: Element, out: Segment[]): void {
  // One read of the names instead of a question per attribute.
  const names = element.getAttributeNames();
  for (const { attribute, applies } of TRANSLATABLE_ATTRIBUTES) {
    if (!names.includes(attribute) || names.includes(attributeMarker(attribute)) || !applies(element)) continue;
    const text = element.getAttribute(attribute)?.trim() ?? "";
    // Nothing to say, or nothing that reads as language: a url, a token, a single letter.
    if (text.length < 2 || !LETTER.test(text)) continue;
    out.push({ kind: "attribute", element, attribute, text, lang: effectiveLang(element) });
  }
}

// Where the original value of a translated attribute is kept, so restoring needs no bookkeeping
// beyond the page itself and a reload cannot leave a half-translated tooltip behind.
export function attributeMarker(attribute: string): string {
  return `data-glossa-was-${attribute.replace(/[^a-z0-9-]/gi, "-")}`;
}

// Anything the page marked as untranslatable, checked without the rest of the skip rules: an input
// inside a `translate="no"` block still has a placeholder, and it still must not be touched.
// The nearest element that says anything decides. translate="no" and the notranslate class protect
// a subtree, and translate="yes" (or an empty translate) takes part of one back, the way the
// attribute is specified: Mastodon marks its whole app notranslate and every post translate="yes"
// (TWP #651).
const TRANSLATE_MARKERS = "[translate], .notranslate";

// With `overridePageOptOut`, the reader chose to translate a page that opts out as a whole: a marker
// on `<html>` or `<body>` no longer counts, and every one inside still does.
function isProtected(element: Element, options?: Pick<SegmentOptions, "overridePageOptOut">): boolean {
  const override = options?.overridePageOptOut === true;
  const doc = element.ownerDocument;
  for (let marker = element.closest(TRANSLATE_MARKERS); marker; marker = marker.parentElement?.closest(TRANSLATE_MARKERS) ?? null) {
    if (override && (marker === doc.documentElement || marker === doc.body)) continue;
    const value = marker.getAttribute("translate")?.trim().toLowerCase();
    if (value === "yes" || value === "") return false;
    if (value === "no" || marker.classList.contains("notranslate")) return true;
  }
  // The property below inherits whatever the root said, which the reader just overruled.
  if (override) return false;
  // No marker in the tree. A browser's `translate` property can still say no (a script set it, or
  // the state comes from somewhere a selector cannot see), and it is the browser's own answer.
  const html = element as HTMLElement;
  return "translate" in html && html.translate === false;
}

// Whether the page opts out of translation as a whole, with translate="no" or the notranslate class
// on `<html>` or `<body>`. A Translate click then finds nothing, and the reader should hear why.
export function rootOptedOut(doc: Document): boolean {
  return doc.body !== null && isProtected(doc.body);
}

// The parts of a protected region its page handed back with translate="yes", outermost only.
function takenBack(region: Element): Element[] {
  const islands = Array.from(region.querySelectorAll('[translate="yes" i], [translate=""]'));
  return islands.filter((island) => !islands.some((other) => other !== island && other.contains(island)));
}

// The language this unit is written in, as the page declares it. A `lang` deeper in the tree wins
// over the one on `<html>`, which is the whole point: a quoted paragraph in another language must
// not go through the page's route.
function effectiveLang(start: Element | null): string | null {
  // A `lang` on one of our own replaced units is the target language we stamped there, not the
  // language of the page's content. Skipping those keeps new source text inside a translated block
  // from looking like it is already translated.
  const holder = start?.closest(`[lang]:not([${UNIT_ATTRIBUTE}])`);
  const value = holder?.getAttribute("lang")?.trim();
  return value ? value : null;
}

// Serialise a unit for the engine. Protected inline descendants become `var` placeholders that
// Bergamot passes through untouched; the originals are returned so the renderer can put them
// back by index. Clone and original are walked with the same selector, so indexes line up.
function hasComment(element: Element): boolean {
  return element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_COMMENT).nextNode() !== null;
}

function removeComments(root: Element): void {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
  const found: Node[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) found.push(node);
  for (const comment of found) comment.parentNode?.removeChild(comment);
}

// Inline code and kept glossary terms with space on both sides go to the engine readable, so it can
// translate the sentence around them (src/engine/readable-holds.ts). Glued ones ("v1.<code>2</code>")
// stay opaque, since the engine puts spaces around a word it reads, and so do long ones, where a
// rewritten term is likelier and the sentence gains little.
const READABLE_HOLD_SELECTOR = "code, kbd, samp, var";
const READABLE_HOLD_LENGTH = 64;

function markReadable(placeholder: Element): void {
  const text = (placeholder.textContent ?? "").trim();
  if (placeholder.getAttribute(PAD_ATTRIBUTE) !== "lr" || text.length === 0 || text.length > READABLE_HOLD_LENGTH) return;
  placeholder.setAttribute(READ_ATTRIBUTE, "");
}

export function serializeUnit(element: Element, glossary?: Glossary | null): { html: string; holds: Hold[]; replaced: boolean } {
  stampIds(element);
  // A field is never a hold, and neither is anything inside one: fields are emptied below, and
  // original and clone have to be filtered the same way for the indexes to line up.
  const outsideFields = (held: Element) => !held.closest(FORM_FIELD_SELECTOR);
  const holds: Hold[] = Array.from(element.querySelectorAll(HOLD_SELECTOR)).filter(outsideFields);
  const hasFields = element.querySelector(FORM_FIELD_SELECTOR) !== null;
  const source = unitText(element);
  const comments = hasComment(element);
  if (holds.length === 0 && !hasFields && !comments && !hasRuns(source, glossary)) {
    return { html: element.innerHTML, holds, replaced: false };
  }
  const clone = element.cloneNode(true) as Element;
  // Comments go nowhere. The engine would have to carry each one around the words it reorders
  // (Bugzilla 1908933), and the page keeps its own, which "show original" puts back.
  if (comments) removeComments(clone);
  const cloneHolds = Array.from(clone.querySelectorAll(HOLD_SELECTOR)).filter(outsideFields);
  // Before any placeholder or protected-text scan, so neither ever sees what is in a field.
  emptyFields(clone);
  cloneHolds.forEach((held, index) => {
    // A protected element nested in another protected element is already covered by its parent.
    if (held.parentElement?.closest(HOLD_SELECTOR)) return;
    const placeholder = clone.ownerDocument.createElement("var");
    placeholder.setAttribute(HOLD_ATTRIBUTE, String(index));
    // The sides where the page had whitespace, as text-run holds record them, so a marker glued to
    // its sentence ("ciudad.[1]") never comes back with a space in front.
    placeholder.setAttribute(PAD_ATTRIBUTE, elementPadSides(held));
    placeholder.textContent = held.textContent ?? "";
    if (held.matches(READABLE_HOLD_SELECTOR)) markReadable(placeholder);
    held.replaceWith(placeholder);
  });
  const replaced = protectText(clone, holds, glossary) > 0;
  return { html: clone.innerHTML, holds, replaced };
}

function stampIds(element: Element): void {
  let index = 0;
  for (const child of element.querySelectorAll("*")) {
    // What is inside a field (a select's options) is never sent and never comes back, so it is not
    // numbered: a number left on the page's own option would outlive the translation.
    if (child.parentElement?.closest(FORM_FIELD_SELECTOR)) continue;
    child.setAttribute(ID_ATTRIBUTE, String(index++));
  }
}

// Take the numbering back off, which is what restoring a unit has to do.
export function clearIds(element: Element): void {
  element.removeAttribute(ID_ATTRIBUTE);
  for (const child of element.querySelectorAll(`[${ID_ATTRIBUTE}]`)) {
    child.removeAttribute(ID_ATTRIBUTE);
  }
}

// Runs of text the engine must not touch. It has been seen putting a space inside a query string
// (`ruta? x=1`) and translating the domain of an email address (`ejemplo` to `example`), and long
// digit runs come back duplicated. Short numbers stay in the sentence: a model that cannot see
// "5 libros" has no way to get the agreement right, and a number welded to letters (`RTX4090`) is
// part of a word, not a reference.
//
// The quantifiers are bounded. An unbroken 16k-character token (an inline data URI, a hash) makes an
// unbounded version backtrack for hundreds of milliseconds on the page's critical path.
const PROTECTED_PATTERN = [
  // scheme://rest, never ending on sentence punctuation
  "[a-z][a-z0-9+.-]{0,31}://[^\\s<>\"']{0,512}[^\\s<>\"'.,;:!?)\\]}]",
  // bare www host and path
  "www\\.[a-z0-9][^\\s<>\"']{0,512}[^\\s<>\"'.,;:!?)\\]}]",
  // local@domain.tld
  "[^\\s<>\"'@,;:()\\[\\]]{1,128}@[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\\.[a-z0-9-]{1,63})*\\.[a-z]{2,24}",
  // A grouped number comes first, so 2026-09-10 is one run rather than "2026" plus a tail. A letter
  // may sit in front of a group ("v1.2.3" is a version string), but a plain digit run welded to
  // letters is part of a word ("RTX4090"), so that one needs clear space on both sides.
  "\\d{1,16}(?:[.,:/-]\\d{1,16}){2,8}(?![\\p{L}\\p{N}])",
  "(?<![\\p{L}\\p{N}])\\d{4,32}(?![\\p{L}\\p{N}])"
].join("|");

// Two regexes over one pattern on purpose. A `/g` regex carries `lastIndex` between calls, and a
// `test()` that leaves it set makes the next unit's scan start in the middle of its text and miss
// everything before it. The gate is stateless; only the scanner is global.
const PROTECTED_GATE = new RegExp(PROTECTED_PATTERN, "iu");
const PROTECTED_SCANNER = new RegExp(PROTECTED_PATTERN, "giu");

// Account, card and phone numbers, held whole when they check out: an IBAN by its mod-97 check
// digits, a card number by Luhn, a phone number by its leading "+" and the 7 to 15 digits E.164
// allows. The patterns above held these only in 4-digit pieces, so an IBAN's country code, check
// digits and short tail went to the engine as prose, and an unspaced IBAN or `+34 912 345 678` went
// whole. Firefox, which holds no digits, has dropped a character from an IBAN (Bugzilla 2104219).
// Case-sensitive on purpose: an IBAN's letters are capitals.
const CHECKED_PATTERN = [
  "(?<iban>(?<![\\p{L}\\p{N}])[A-Z]{2}\\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?(?![\\p{L}\\p{N}]))",
  "(?<card>(?<![\\p{L}\\p{N}])\\d{4}(?:[ -]\\d{4}){2,3}(?:[ -]\\d{1,3})?(?![\\p{L}\\p{N}])|(?<![\\p{L}\\p{N}])\\d{4}[ -]\\d{6}[ -]\\d{4,5}(?![\\p{L}\\p{N}]))",
  "(?<phone>(?<![\\p{L}\\p{N}+])\\+\\d{1,3}(?:[ .-]?(?:\\(\\d{1,4}\\)|\\d{1,4}))(?:[ .-]?\\d{2,5}){1,5}(?![\\p{L}\\p{N}]))"
].join("|");
const CHECKED_GATE = new RegExp(CHECKED_PATTERN, "u");
const CHECKED_SCANNER = new RegExp(CHECKED_PATTERN, "gu");

function ibanValid(candidate: string): boolean {
  const iban = candidate.replace(/ /g, "");
  if (iban.length < 15 || iban.length > 34) return false;
  let remainder = 0;
  for (const char of iban.slice(4) + iban.slice(0, 4)) {
    const value = char >= "A" ? char.charCodeAt(0) - 55 : Number(char);
    remainder = ((value > 9 ? remainder * 100 : remainder * 10) + value) % 97;
  }
  return remainder === 1;
}

function luhnValid(candidate: string): boolean {
  const digits = candidate.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) digit = digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
    sum += digit;
  }
  return sum % 10 === 0;
}

function phoneValid(candidate: string): boolean {
  const digits = candidate.replace(/\D/g, "").length;
  return digits >= 7 && digits <= 15;
}

// How much of a match passes its check, cut back a group at a time: a greedy match can take in the
// next word ("ES91 2100 0418 4502 0005 1332 BBVA"). Zero when no start of it does.
function checkedLength(match: string, valid: (candidate: string) => boolean): number {
  for (let end = match.length; end > 0; end = Math.max(match.lastIndexOf(" ", end - 1), match.lastIndexOf("-", end - 1))) {
    if (valid(match.slice(0, end))) return end;
  }
  return 0;
}

// Where the source text had whitespace next to a placeholder, so the renderer knows which side may
// get a space back when the engine drops it. "v1.2.3" must not come back as "v 1.2.3".
export const PAD_ATTRIBUTE = "data-glossa-pad";

export function hasProtectedText(text: string): boolean {
  return PROTECTED_GATE.test(text) || CHECKED_GATE.test(text);
}

// A run of text to hold. `replacement` is the user's translation of a glossary term; null keeps the
// run exactly as written.
interface Run {
  start: number;
  end: number;
  replacement: string | null;
  // A glossary term, as against a url, address or number.
  term: boolean;
}

function hasGlossaryTerm(text: string, glossary: Glossary | null | undefined): boolean {
  if (!glossary) return false;
  glossary.scanner.lastIndex = 0;
  const found = glossary.scanner.test(text);
  glossary.scanner.lastIndex = 0;
  return found;
}

function hasRuns(text: string, glossary: Glossary | null | undefined): boolean {
  return hasProtectedText(text) || hasGlossaryTerm(text, glossary);
}

// Every run of a text to hold, in order and none overlapping: the user's glossary terms and the
// urls, addresses and numbers above. Where two overlap, the one that starts first wins, and of two
// that start together the longer one, so a term at the start of an email address or inside a url
// stays part of it. Only a term that covers exactly what a pattern covers wins over it.
function findRuns(text: string, glossary: Glossary | null | undefined): Run[] {
  const runs: Run[] = [];
  if (hasGlossaryTerm(text, glossary)) {
    const { scanner, translationOf } = glossary!;
    for (let match = scanner.exec(text); match; match = scanner.exec(text)) {
      runs.push({ start: match.index, end: match.index + match[0].length, replacement: translationOf(match[0]), term: true });
    }
    scanner.lastIndex = 0;
  }
  if (PROTECTED_GATE.test(text)) {
    PROTECTED_SCANNER.lastIndex = 0;
    for (let match = PROTECTED_SCANNER.exec(text); match; match = PROTECTED_SCANNER.exec(text)) {
      runs.push({ start: match.index, end: match.index + match[0].length, replacement: null, term: false });
    }
  }
  // A checked number starts at or before the 4-digit pieces above, and is longer, so it wins.
  if (CHECKED_GATE.test(text)) {
    CHECKED_SCANNER.lastIndex = 0;
    for (let match = CHECKED_SCANNER.exec(text); match; match = CHECKED_SCANNER.exec(text)) {
      const groups = match.groups ?? {};
      const valid = groups["iban"] ? ibanValid : groups["card"] ? luhnValid : phoneValid;
      const length = checkedLength(match[0], valid);
      if (length > 0) runs.push({ start: match.index, end: match.index + length, replacement: null, term: false });
    }
  }
  // A stable sort keeps a term ahead of a pattern of the same span.
  runs.sort((a, b) => a.start - b.start || b.end - a.end);
  let end = 0;
  return runs.filter((run) => {
    if (run.start < end) return false;
    end = run.end;
    return true;
  });
}

// Elements that end a run of text for this purpose. A line break, an image or a form field sits
// between two words; a <wbr>, <b> or <span> inside a url does not.
const RUN_BREAK_TAGS = new Set(["BR", "HR", "IMG", "INPUT", "SELECT", "TEXTAREA", "BUTTON"]);

// A url, address or number the page wrapped partly in an inline tag (`https://ejemplo.<b>es</b>`,
// or a <wbr> for line breaking) is only visible in the unit's joined text: scanned one text node at
// a time, the tail inside the tag reaches the engine as prose. Each such run becomes one placeholder
// holding every node it touches, inline tags included, so the engine gets none of it and the tags
// come back intact. A run inside a single text node is left to the per-node pass that follows.
function protectRunsAcrossTags(clone: Element, holds: Hold[], glossary: Glossary | null | undefined): number {
  const doc = clone.ownerDocument;
  let replaced = 0;
  const pieces: Array<{ node: Text; start: number }> = [];
  let flat = "";
  const walker = doc.createTreeWalker(clone, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      if (RUN_BREAK_TAGS.has((node as Element).tagName)) flat += "\n";
      continue;
    }
    const text = node as Text;
    // Already protected, by the engine or by a placeholder: a boundary no run may cross.
    if (text.parentElement?.closest(`var, code, kbd, samp, math, ${HOLD_SELECTOR}`)) {
      flat += "\n";
      continue;
    }
    pieces.push({ node: text, start: flat.length });
    flat += text.data;
  }
  if (pieces.length < 2 || !hasRuns(flat, glossary)) return 0;
  // Last first: holding a run splits and moves only nodes after every run still to be handled.
  for (const { start, end, replacement } of findRuns(flat, glossary).reverse()) {
    const first = locateInPieces(pieces, start, false);
    const last = locateInPieces(pieces, end, true);
    if (!first || !last || first.node === last.node) continue;
    if (last.at < last.node.data.length) last.node.splitText(last.at);
    const startNode = first.at > 0 ? first.node.splitText(first.at) : first.node;
    const endNode = last.node;
    // The run is held as whole children of the nearest element holding both of its ends.
    const ancestors = new Set<Node>();
    for (let node: Node | null = startNode; node; node = node.parentNode) ancestors.add(node);
    let common: Node | null = endNode;
    while (common && !ancestors.has(common)) common = common.parentNode;
    if (!common) continue;
    const childOf = (node: Node): Node => {
      let current = node;
      while (current.parentNode && current.parentNode !== common) current = current.parentNode;
      return current;
    };
    // A protected element or a line break inside the run counts differently in the joined text than
    // in the page's, so such a run is left to the per-node pass. This also keeps a placeholder from
    // ever landing inside a hold: its text is a boundary no match crosses.
    const range = doc.createRange();
    range.setStart(startNode, 0);
    range.setEnd(endNode, endNode.data.length);
    if (range.toString() !== flat.slice(start, end)) continue;
    // When the element at either end also holds other words (`https://ejemplo.<b>es y disfruta de
    // la tienda</b>`, or a link whose text ends in half an address), it is split at the run's edge
    // the way Range.extractContents splits it: a shallow copy takes the other words, so they still
    // reach the engine as prose, and only the matched part is held. Both halves keep the element's
    // number, so replace mode puts the page's own element on the first of them and a plain copy on
    // the other, and "show original" gives the page its element back whole.
    const firstChild = splitBefore(childOf(startNode), startNode);
    const lastChild = splitAfter(childOf(endNode), endNode);
    const held: Node[] = [];
    for (let node: Node | null = firstChild; node; node = node.nextSibling) {
      held.push(node);
      if (node === lastChild) break;
    }
    const before = firstChild.previousSibling?.textContent ?? "";
    const after = lastChild.nextSibling?.textContent ?? "";
    const placeholder = doc.createElement("var");
    placeholder.setAttribute(HOLD_ATTRIBUTE, String(holds.length));
    placeholder.setAttribute(PAD_ATTRIBUTE, `${!before || SPACE.test(before.slice(-1)) ? "l" : ""}${!after || SPACE.test(after.charAt(0)) ? "r" : ""}`);
    placeholder.textContent = replacement ?? held.map((node) => node.textContent ?? "").join("");
    common.insertBefore(placeholder, firstChild);
    const fragment = doc.createDocumentFragment();
    fragment.append(...held);
    // A glossary term with a translation of its own comes back as that text, without the page's
    // tags inside the term: there is nothing in the translation for them to wrap.
    holds.push(replacement === null ? fragment : doc.createTextNode(replacement));
    if (replacement !== null) replaced++;
  }
  return replaced;
}

// Splits `top`, an element holding `node`, just before `node`: each element on the way down keeps
// what comes before, and a shallow copy of it, placed right after it, takes `node` and the rest.
// Returns what holds `node` at `top`'s level, which is `top` itself when nothing came before it.
function splitBefore(top: Node, node: Node): Node {
  for (let moving = node; moving !== top; ) {
    const parent = moving.parentNode as Element;
    let next: Node = parent;
    if (moving.previousSibling) {
      const copy = parent.cloneNode(false) as Element;
      const rest: Node[] = [];
      for (let sibling: Node | null = moving; sibling; sibling = sibling.nextSibling) rest.push(sibling);
      copy.append(...rest);
      parent.after(copy);
      next = copy;
    }
    if (parent === top) return next;
    moving = next;
  }
  return top;
}

// The mirror of splitBefore: `top` keeps `node` and what comes before it, and shallow copies placed
// after it take the rest.
function splitAfter(top: Node, node: Node): Node {
  for (let moving = node; moving !== top; ) {
    const parent = moving.parentNode as Element;
    if (moving.nextSibling) {
      const copy = parent.cloneNode(false) as Element;
      const rest: Node[] = [];
      for (let sibling: Node | null = moving.nextSibling; sibling; sibling = sibling.nextSibling) rest.push(sibling);
      copy.append(...rest);
      parent.after(copy);
    }
    moving = parent;
  }
  return top;
}

// The text node holding a position of the joined text. An end position belongs to the node it
// closes, a start position to the node it opens. The pieces are in document order, so this is a
// binary search: a paragraph with thousands of split numbers would otherwise scan every piece for
// every match.
function locateInPieces(pieces: Array<{ node: Text; start: number }>, offset: number, end: boolean): { node: Text; at: number } | null {
  let low = 0;
  let high = pieces.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const from = pieces[middle]!.start;
    if (end ? from < offset : from <= offset) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  if (found < 0) return null;
  const piece = pieces[found]!;
  const to = piece.start + piece.node.data.length;
  if (end ? offset > to : offset >= to) return null;
  return { node: piece.node, at: offset - piece.start };
}

// Text-level holds, applied to the clone only. Each match becomes the same `var` placeholder an
// untranslatable element gets, and the exact original characters are kept to be put back.
// Returns how many glossary terms were held with a translation of their own.
function protectText(clone: Element, holds: Hold[], glossary: Glossary | null | undefined): number {
  let replaced = protectRunsAcrossTags(clone, holds, glossary);
  const doc = clone.ownerDocument;
  const walker = doc.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node as Text);
  for (const text of texts) {
    // Anything already protected, verbatim by the engine or by a placeholder, is left alone.
    if (text.parentElement?.closest(PROTECTED_SELECTOR)) continue;
    if (!hasRuns(text.data, glossary)) continue;
    const fragment = doc.createDocumentFragment();
    let cursor = 0;
    for (const { start, end, replacement, term } of findRuns(text.data, glossary)) {
      // A term is a whole word only if the text around it says so, and at the edge of a text node
      // that text is in the next node: `el <b>Rust</b>y` has no word "Rust" in it.
      if (term && start === 0 && isSpacedWordChar(text.data.charAt(0)) && isSpacedWordChar(neighbourChar(clone, text, false))) continue;
      if (term && end === text.data.length && isSpacedWordChar(text.data.charAt(end - 1)) && isSpacedWordChar(neighbourChar(clone, text, true))) {
        continue;
      }
      if (replacement !== null) replaced++;
      if (start > cursor) fragment.append(doc.createTextNode(text.data.slice(cursor, start)));
      const kept = replacement ?? text.data.slice(start, end);
      const placeholder = doc.createElement("var");
      placeholder.setAttribute(HOLD_ATTRIBUTE, String(holds.length));
      placeholder.setAttribute(PAD_ATTRIBUTE, padSides(text.data, start, end));
      placeholder.textContent = kept;
      // A term kept as it is reads like the page's own word. One with a translation of its own
      // carries target-language text, which would only confuse the engine.
      if (term && replacement === null) markReadable(placeholder);
      holds.push(doc.createTextNode(kept));
      fragment.append(placeholder);
      cursor = end;
    }
    if (cursor < text.data.length) fragment.append(doc.createTextNode(text.data.slice(cursor)));
    text.replaceWith(fragment);
  }
  return replaced;
}

// Text the engine copies through as it is, or that a placeholder already stands for.
const PROTECTED_SELECTOR = `var, code, kbd, samp, math, ${HOLD_SELECTOR}`;

// The character a reader sees next to one edge of a text node, across inline tags. A line break, a
// field or anything protected in between is a gap, the same as the edge of the unit.
function neighbourChar(clone: Element, text: Text, forward: boolean): string {
  const walker = clone.ownerDocument.createTreeWalker(clone, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  walker.currentNode = text;
  const step = () => (forward ? walker.nextNode() : walker.previousNode());
  for (let node = step(); node && node !== clone; node = step()) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node as Element;
      if (RUN_BREAK_TAGS.has(element.tagName) || element.matches(PROTECTED_SELECTOR)) return "";
      continue;
    }
    const data = (node as Text).data;
    if (!data) continue;
    if ((node as Text).parentElement?.closest(PROTECTED_SELECTOR)) return "";
    return forward ? data.charAt(0) : data.slice(-1);
  }
  return "";
}

const SPACE = /\s/u;

function padSides(data: string, start: number, end: number): string {
  const left = start === 0 || SPACE.test(data.charAt(start - 1));
  const right = end >= data.length || SPACE.test(data.charAt(end));
  return `${left ? "l" : ""}${right ? "r" : ""}`;
}

// The same for a whole element: what touches it is the last character of whatever comes before it
// and the first of whatever comes after, text or element. Nothing on a side counts as space, the
// way a run at the edge of a text node does.
function elementPadSides(element: Element): string {
  const before = element.previousSibling?.textContent ?? "";
  const after = element.nextSibling?.textContent ?? "";
  const left = before === "" || SPACE.test(before.slice(-1));
  const right = after === "" || SPACE.test(after.charAt(0));
  return `${left ? "l" : ""}${right ? "r" : ""}`;
}

// The serialized unit with every placeholder's content removed, which is what the engine is
// actually being asked to translate.
function textOutsideHolds(html: string): string {
  return html.replace(/<var [^>]*data-glossa-hold[^>]*>[\s\S]*?<\/var>/gi, "").replace(/<[^>]+>/g, "");
}

export function shouldSkip(element: Element, options: SegmentOptions): boolean {
  if (SKIP_TAGS.has(element.tagName)) return true;
  if (element.hasAttribute(UNIT_ATTRIBUTE)) return true;
  if (element.classList.contains(TRANSLATION_CLASS)) return true;
  if (element.matches(NON_TEXT_SELECTOR)) return true;
  if (isProtected(element, options)) return true;
  const html = element as HTMLElement;
  if (html.hidden) return true;
  if (options.skipFormFields && html.isContentEditable) return true;
  if (element.getAttribute("aria-hidden") === "true" && !element.querySelector("*")) return true;
  return false;
}

// A form field is one of the page's live widgets, and what is in it (typed text, the options of a
// select, a hidden input's token) never goes to the engine. It stays in its sentence as an empty
// element carrying nothing but its number, so the words around it keep their context and replace
// mode can put the live field back where the engine left the slot. The renderer does the rest.
export const FORM_FIELD_SELECTOR = "input, select, textarea";

// What a unit says, leaving out anything typed or listed in its form fields.
function unitText(element: Element): string {
  if (!element.querySelector(FORM_FIELD_SELECTOR)) return element.textContent ?? "";
  const clone = element.cloneNode(true) as Element;
  emptyFields(clone);
  return clone.textContent ?? "";
}

// A field goes to the engine as an empty element with its number and nothing else: no options, no
// text, no value, no name.
function emptyFields(root: Element): void {
  for (const field of root.querySelectorAll(FORM_FIELD_SELECTOR)) {
    field.replaceChildren();
    for (const attribute of Array.from(field.attributes)) {
      if (attribute.name !== ID_ATTRIBUTE) field.removeAttribute(attribute.name);
    }
  }
}

// A closed shadow root is out of the page's reach, not an extension's, and widgets built on closed
// roots otherwise stay untranslated. Firefox gives content scripts an `openOrClosedShadowRoot`
// property on every element (with the dom API alone, Firefox 156 left the smoke's closed root
// untranslated, 2026-09-23); Chrome gives
// them chrome.dom.openOrClosedShadowRoot. Read through the globals so the unit tests, which have no
// extension API, get the open root.
type DomApi = { dom?: { openOrClosedShadowRoot?: (element: HTMLElement) => ShadowRoot | null | undefined } };

// The elements a page can attach a shadow root to: custom elements and the tags attachShadow()
// accepts. Firefox's property also hands out the browser's own roots behind an <input type=date>,
// <video> controls or <details>, and the text in there is the browser's, not the page's.
const SHADOW_HOSTS = new Set([
  "ARTICLE", "ASIDE", "BLOCKQUOTE", "BODY", "DIV", "FOOTER", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER",
  "MAIN", "NAV", "P", "SECTION", "SPAN"
]);

function shadowRootOf(element: Element): ShadowRoot | null {
  if (!SHADOW_HOSTS.has(element.tagName) && !element.localName.includes("-")) return null;
  const own = (element as { openOrClosedShadowRoot?: ShadowRoot | null }).openOrClosedShadowRoot;
  if (own !== undefined) return own;
  const extension = globalThis as { browser?: DomApi; chrome?: DomApi };
  const dom = extension.browser?.dom ?? extension.chrome?.dom;
  if (dom?.openOrClosedShadowRoot) {
    try {
      return dom.openOrClosedShadowRoot(element as HTMLElement) ?? null;
    } catch {
      // Not an element it accepts (an SVG node, say), which has no root worth walking anyway.
    }
  }
  return element.shadowRoot;
}

function isContainer(element: Element): boolean {
  for (const child of element.children) {
    if (BLOCK_TAGS.has(child.tagName)) return true;
    if (shadowRootOf(child)) return true;
  }
  // An inline wrapper can still hold blocks: card grids are built as `div > a > div`, and sending
  // the wrapper as one unit makes bilingual mode append a second copy of every card in it. That
  // only applies to an element with no prose of its own. A paragraph with a footnote tooltip
  // inside a `<sup><a>` has to stay one sentence, which is the whole point of block-level units.
  if (hasOwnText(element)) return false;
  for (const child of element.children) {
    if (child.querySelector(BLOCK_SELECTOR)) return true;
  }
  return false;
}

function hasOwnText(element: Element): boolean {
  for (const child of element.childNodes) {
    if (child.nodeType === Node.TEXT_NODE && LETTER.test((child as Text).data)) return true;
  }
  return false;
}

// Skip units that are laid out invisible. checkVisibility accounts for ancestor display:none and
// content-visibility, which is exactly the class of hidden menus and templates we want to defer
// until the observer sees them appear.
function isRenderable(element: Element): boolean {
  const probe = element as Element & { checkVisibility?: (options?: { checkVisibilityCSS?: boolean }) => boolean };
  if (typeof probe.checkVisibility === "function") {
    return probe.checkVisibility({ checkVisibilityCSS: true });
  }
  return true;
}

function isMarkedText(node: Text): boolean {
  const next = node.nextSibling;
  return Boolean(next && next.nodeType === Node.ELEMENT_NODE && (next as Element).tagName === TRANSLATION_TAG);
}

// The element a segment lives in, whatever kind it is.
export function segmentElement(segment: Segment): Element | null {
  switch (segment.kind) {
    case "element":
    case "attribute":
    case "label":
      return segment.element;
    case "text":
      return segment.node.parentElement;
  }
}

// How much text a segment carries, for batching.
export function segmentLength(segment: Segment): number {
  return segment.kind === "element" ? segment.html.length : segment.text.length;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function segmentFragment(segment: Segment, glossary?: Glossary | null): string {
  return segment.kind === "element" ? segment.html : plainFragment(segment.text, glossary);
}

// What a placeholder in plain text stands for. It rides in an attribute because the engine cannot be
// trusted with the placeholder's body: the English to Japanese model hands a `var` back with its
// tag and attributes intact and nothing inside it, wherever the var starts or ends the sentence
// (measured 2026-12-07, with attribute values coming back byte for byte from three models). A unit
// never notices, since it puts its holds back from the page by number. Plain text has no page node
// to go back to, so the placeholder says what it is.
export const KEEP_ATTRIBUTE = "data-glossa-keep";

function escapeAttribute(text: string): string {
  return escapeHtml(text).replace(/"/g, "&quot;");
}

// Plain text for the engine (a tooltip, a label, a selection), with each glossary term in a `var`
// the engine copies through. The var carries what the term becomes, and a hold number no unit
// uses, so the renderer puts that text back. Urls and addresses are found too, only so that a term
// inside one is left alone: `rust` in https://github.com/rust-lang/rust is part of the address.
export function plainFragment(text: string, glossary?: Glossary | null): string {
  if (!hasGlossaryTerm(text, glossary)) return escapeHtml(text);
  let out = "";
  let cursor = 0;
  for (const { start, end, replacement, term } of findRuns(text, glossary)) {
    if (!term) continue;
    out += escapeHtml(text.slice(cursor, start));
    const pad = padSides(text, start, end);
    const kept = replacement ?? text.slice(start, end);
    out += `<var ${HOLD_ATTRIBUTE}="-1" ${PAD_ATTRIBUTE}="${pad}" ${KEEP_ATTRIBUTE}="${escapeAttribute(kept)}">${escapeHtml(kept)}</var>`;
    cursor = end;
  }
  return out + escapeHtml(text.slice(cursor));
}

