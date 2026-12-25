import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";

// A url, address or number the page wrapped partly in an inline tag has to reach the engine as one
// placeholder, not as a protected head and an unprotected tail, and come back byte for byte with
// its tags still in place.

const window = new Window();
const globals = globalThis as Record<string, unknown>;
globals.window = window;
globals.document = window.document;
globals.Node = window.Node;
globals.Element = window.Element;
globals.ShadowRoot = window.ShadowRoot;
globals.Document = window.Document;
globals.DocumentFragment = window.DocumentFragment;
globals.HTMLElement = window.HTMLElement;
globals.DOMParser = window.DOMParser;
globals.NodeFilter = window.NodeFilter;

const { collectSegments } = await import("../src/content/segmenter.ts");
const { Renderer } = await import("../src/content/renderer.ts");

const options = { skipFormFields: true };
const replace = { displayMode: "replace" as const, showOriginalOnHover: false, targetLanguage: "en" };
const bilingual = { displayMode: "bilingual" as const, showOriginalOnHover: false, targetLanguage: "en" };
const PLACEHOLDER = /<var [^>]*data-glossa-hold[^>]*>[\s\S]*?<\/var>/g;

function unitOf(html: string) {
  window.document.body.innerHTML = html;
  const segment = collectSegments(window.document.body as unknown as Element, options).find((candidate) => candidate.kind === "element");
  assert.ok(segment && segment.kind === "element", "the paragraph is not a unit");
  return segment;
}

// What the engine is asked to translate: the unit with every placeholder's content taken out.
function visible(html: string): string {
  return html.replace(PLACEHOLDER, "").replace(/<[^>]+>/g, "");
}

// Stands in for the engine: translates the words it can see and hands every placeholder back as is.
function engine(html: string, words: Record<string, string>): string {
  let out = html;
  for (const [from, to] of Object.entries(words)) out = out.replace(from, to);
  return out;
}

const byId = (id: string) => window.document.getElementById(id) as unknown as HTMLElement;

test("a url whose tail the page put in <b> is held whole and comes back byte for byte", () => {
  const unit = unitOf(`<p id="p">Visita https://ejemplo.<b id="tail">es/catalogo</b> antes de venir.</p>`);
  assert.ok(!/ejemplo|catalogo/.test(visible(unit.html)), `part of the url reached the engine: "${visible(unit.html)}"`);
  new Renderer().apply(unit, engine(unit.html, { Visita: "Visit", "antes de venir.": "before you come." }), replace);
  const text = byId("p").textContent ?? "";
  assert.match(text, /^Visit https:\/\/ejemplo\.es\/catalogo before you come\.$/, text);
  assert.equal(byId("p").querySelectorAll("b").length, 1, "the <b> was lost or doubled");
  assert.equal(byId("tail").textContent, "es/catalogo");
});

test("an address split by a <span> survives into a bilingual copy with the span", () => {
  const unit = unitOf(`<p id="p">Escribe a info@ejemplo.<span>es</span> hoy mismo, por favor.</p>`);
  assert.ok(!/info|ejemplo/.test(visible(unit.html)), `part of the address reached the engine: "${visible(unit.html)}"`);
  new Renderer().apply(unit, engine(unit.html, { "Escribe a": "Write to", "hoy mismo, por favor.": "today, please." }), bilingual);
  const copy = window.document.querySelector("glossa-translation");
  assert.ok(copy, "no translation was shown");
  assert.match(copy.textContent ?? "", /Write to info@ejemplo\.es today, please\./);
  assert.ok(copy.querySelector("span"), "the span was lost from the copy");
});

test("a url broken up with <wbr> for line wrapping is one run", () => {
  const unit = unitOf(`<p>Descarga https://ejemplo.es/<wbr>descargas/<wbr>glossa.zip cuando quieras.</p>`);
  assert.ok(!/descargas|glossa\.zip/.test(visible(unit.html)), `part of the url reached the engine: "${visible(unit.html)}"`);
  assert.equal(unit.holds.length, 1, `the url was held in ${unit.holds.length} pieces`);
  assert.match(visible(unit.html), /Descarga\s+cuando quieras/);
});

test("a line break still ends a run: the next line is prose", () => {
  const unit = unitOf(`<p>Visita https://ejemplo.es<br>Siguiente línea del texto.</p>`);
  assert.match(visible(unit.html), /Siguiente línea del texto/, "the line after the break was held with the url");
});

test("a run inside one text node is held exactly as before", () => {
  const unit = unitOf(`<p>Visita https://ejemplo.es/catalogo hoy mismo.</p>`);
  assert.equal(unit.holds.length, 1);
  assert.match(visible(unit.html), /^Visita\s+hoy mismo\.$/);
});

test("prose that shares a tag with part of an address still reaches the engine", () => {
  const inBold = unitOf(`<p id="p">Visita https://ejemplo.<b>es y disfruta de nuestra tienda en línea</b> hoy mismo.</p>`);
  assert.match(visible(inBold.html), /disfruta de nuestra tienda en línea/, `the words in the <b> were hidden: "${visible(inBold.html)}"`);
  const inLink = unitOf(`<p id="p">Consulta <a href="/x">nuestro catálogo completo en https://ejemplo.</a>es antes de venir.</p>`);
  assert.match(visible(inLink.html), /nuestro catálogo completo en/, `the link text was hidden: "${visible(inLink.html)}"`);
});

test("an address that ends inside a tag holding prose is held up to the tag's edge and the tag comes back whole", () => {
  const probes = [
    {
      html: `<p id="p">Visita https://ejemplo.<b id="b">es y disfruta de nuestra tienda en línea</b> hoy mismo.</p>`,
      sent: "Visita  y disfruta de nuestra tienda en línea hoy mismo.",
      words: { Visita: "Visit", "y disfruta de nuestra tienda en línea": "and enjoy our online store", "hoy mismo.": "today." },
      shown: "Visit https://ejemplo.es and enjoy our online store today.",
      tag: "b",
    },
    {
      html: `<p id="p">Consulta <a id="b" href="/x">nuestro catálogo completo en https://ejemplo.</a>es antes de venir.</p>`,
      sent: "Consulta nuestro catálogo completo en  antes de venir.",
      words: { Consulta: "See", "nuestro catálogo completo en": "our full catalog at", "antes de venir.": "before you come." },
      shown: "See our full catalog at https://ejemplo.es before you come.",
      tag: "a",
    },
  ];
  for (const probe of probes) {
    for (const mode of [replace, bilingual]) {
      const unit = unitOf(probe.html);
      assert.equal(visible(unit.html), probe.sent, `${mode.displayMode}: the engine was sent the wrong text`);
      assert.equal(unit.holds.length, 1, `the address was held in ${unit.holds.length} pieces`);
      const renderer = new Renderer();
      renderer.apply(unit, engine(unit.html, probe.words), mode);
      const shown = mode === replace ? byId("p") : window.document.querySelector("glossa-translation");
      assert.equal(shown?.textContent, probe.shown, `${mode.displayMode}: the translation came back wrong`);
      assert.equal(window.document.querySelectorAll("#b").length, 1, `${mode.displayMode}: the page's id was doubled or lost`);
      renderer.restoreAll();
      assert.equal(byId("p").outerHTML, probe.html,`${mode.displayMode}: show original did not give the page its tag back whole`);
    }
  }
});

test("a split run the engine repeats does not repeat the page's ids", () => {
  const unit = unitOf(`<p id="p">Visita https://ejemplo.<b id="tail">es/catalogo</b> antes de venir a la biblioteca.</p>`);
  const placeholder = unit.html.match(PLACEHOLDER)?.[0] ?? "";
  assert.ok(placeholder, "no placeholder in the unit");
  new Renderer().apply(unit, `Visit ${placeholder} or ${placeholder} before coming to the library.`, replace);
  assert.equal(byId("p").querySelectorAll("b").length, 2, "the repeat was dropped");
  assert.equal(window.document.querySelectorAll("#tail").length, 1, "the repeat carried the page's id");
  assert.equal(window.document.querySelectorAll("[data-glossa-id]").length, 0, "numbers were left on the page");
});

test("an IBAN, a card number and an international phone number each go out as one run and come back byte for byte", () => {
  const values = ["DE89 3704 0044 0532 0130 00", "ES9121000418450200051332", "GB29 NWBK 6016 1331 9268 19", "+34 912 345 678", "+1 (555) 123-4567", "4111 1111 1111 1111"];
  for (const value of values) {
    const unit = unitOf(`<p id="p">Paga a ${value} antes del viernes.</p>`);
    const held = unit.html.match(PLACEHOLDER) ?? [];
    assert.equal(held.length, 1, `${value} went out as ${held.length} placeholders: ${unit.html}`);
    assert.equal(visible(unit.html), "Paga a  antes del viernes.", `part of ${value} reached the engine`);
    new Renderer().apply(unit, engine(unit.html, { "Paga a": "Pay", "antes del viernes.": "before Friday." }), replace);
    assert.equal(byId("p").textContent, `Pay ${value} before Friday.`);
  }
  // A bank name after an IBAN looks like one more group of it, and is left out of the run.
  const named = unitOf(`<p id="p">Paga a ES91 2100 0418 4502 0005 1332 BBVA antes del viernes.</p>`);
  assert.equal(visible(named.html), "Paga a  BBVA antes del viernes.");
});

test("a look-alike whose check digits fail is not held as one run, and its sentence is still translated", () => {
  for (const value of ["DE00 3704 0044 0532 0130 00", "4111 1111 1111 1112"]) {
    const unit = unitOf(`<p id="p">Paga a ${value} antes del viernes.</p>`);
    const whole = (unit.html.match(PLACEHOLDER) ?? []).some((placeholder) => placeholder.includes(value));
    assert.ok(!whole, `${value} was held as one run although its check fails`);
    assert.match(visible(unit.html), /^Paga a .* antes del viernes\.$/);
  }
});
