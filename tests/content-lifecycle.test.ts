import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";

// The content script as a page sees it: loaded into a document, talking to a fake extension API
// that records every message it sends and can hold an engine answer back. Used here for what
// happens when the reader leaves a page mid-translation and comes back through the back-forward
// cache.

const window = new Window({ url: "https://example.org/articulo" });
const globals = globalThis as Record<string, unknown>;
for (const name of [
  "Node",
  "Element",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "ShadowRoot",
  "Document",
  "DocumentFragment",
  "DOMParser",
  "NodeFilter",
  "MutationObserver",
  "Event",
  "KeyboardEvent"
]) {
  globals[name] = (window as unknown as Record<string, unknown>)[name];
}
globals.window = window;
globals.document = window.document;
globals.location = window.location;
globals.__GLOSSA_HAS_OFFSCREEN__ = true;

type Message = { type: string; [key: string]: unknown };
const sent: Message[] = [];
// Routes other than the page's own that the fake engine reports as installed.
const installedRoutes = new Set<string>();
let onMessage: ((message: unknown, sender: unknown, respond: (value: unknown) => void) => boolean) | null = null;
// Every translate request waits on this until a test lets it through.
let gate: Promise<void> = Promise.resolve();
// What the engine answers. A test can swap it to leave blocks empty or give a notice.
let answer = (fragments: string[]): Record<string, unknown> => ({
  ok: true,
  fragments: fragments.map((fragment) => `EN ${fragment}`),
  inferenceMs: 1
});

globals.chrome = {
  runtime: {
    onMessage: {
      addListener: (listener: typeof onMessage) => {
        onMessage = listener;
      }
    },
    sendMessage: async (message: Message) => {
      sent.push(message);
      if (message.type === "glossa:detect") return { language: "es", confident: true };
      // Per block: English when it reads like English, otherwise no verdict.
      if (message.type === "glossa:detect-blocks") return { languages: (message["samples"] as string[]).map((sample) => (/\bthe\b/.test(sample) ? "en" : null)) };
      if (message.type === "glossa:route-status") return { hops: [{}], installed: installedRoutes.has(`${message["sourceLanguage"]}->${message["targetLanguage"]}`) };
      if (message.type === "glossa:translate") {
        await gate;
        return answer(message["fragments"] as string[]);
      }
      return undefined;
    }
  },
  storage: { local: { get: async () => ({}) }, onChanged: { addListener: () => undefined } },
  i18n: { getMessage: (key: string) => key, getUILanguage: () => "en-US" }
};

// More paragraphs than one batch holds (24), so a translation takes at least two requests.
window.document.body.innerHTML = Array.from(
  { length: 30 },
  (_, index) => `<p>Este es el párrafo número ${index + 1} de la página, con texto suficiente para traducir.</p>`
).join("");

await import("../src/content/content.ts");
assert.ok(onMessage, "the content script did not listen for commands");

function command(message: Record<string, unknown>): Promise<{ translating: boolean; translated: boolean; detectedLanguage: string | null }> {
  return new Promise((resolve) => {
    onMessage!({ type: "glossa:page-command", ...message }, {}, resolve as (value: unknown) => void);
  });
}

async function until(condition: () => boolean): Promise<void> {
  for (let tries = 0; tries < 400 && !condition(); tries++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(condition(), "timed out waiting");
}

const count = (type: string) => sent.filter((message) => message.type === type).length;

test("leaving the page mid-translation sends nothing more to the engine", async () => {
  let release: () => void = () => undefined;
  gate = new Promise((resolve) => {
    release = resolve;
  });
  const running = command({ command: "translate", targetLanguage: "en", displayMode: "bilingual", showOriginalOnHover: false, skipFormFields: true });
  await until(() => count("glossa:translate") === 1);
  window.dispatchEvent(new window.Event("pagehide"));
  release();
  await running;
  // Give a second batch every chance to go out if something still wanted to send it.
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(count("glossa:translate"), 1, "a batch was sent after the page was left");
  const state = await command({ command: "status" });
  assert.equal(state.translating, false, "the page still claims to be translating");
});

test("coming back from the back-forward cache checks the language again", async () => {
  const before = count("glossa:detect");
  const shown = new window.Event("pageshow");
  Object.defineProperty(shown, "persisted", { value: true });
  window.dispatchEvent(shown);
  await until(() => count("glossa:detect") === before + 1);
});

test("an ordinary page load does not count as coming back", async () => {
  const before = count("glossa:detect");
  const shown = new window.Event("pageshow");
  Object.defineProperty(shown, "persisted", { value: false });
  window.dispatchEvent(shown);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(count("glossa:detect"), before);
});

test("a block the engine refuses is not counted, and its reason is a notice rather than an error", async () => {
  gate = Promise.resolve();
  const refused = (fragment: string) => fragment.includes("número 3 de");
  answer = (fragments) => ({
    ok: true,
    fragments: fragments.map((fragment) => (refused(fragment) ? "" : `EN ${fragment}`)),
    inferenceMs: 1,
    ...(fragments.some(refused) ? { notice: "One block was too long." } : {})
  });
  const state = (await command({
    command: "translate",
    targetLanguage: "en",
    displayMode: "bilingual",
    showOriginalOnHover: false,
    skipFormFields: true
  })) as unknown as { translated: boolean; blocksDone: number; blocksTotal: number; lastError: string | null; notice: string | null };
  assert.equal(state.translated, true);
  assert.equal(state.blocksTotal, 30);
  assert.equal(state.blocksDone, 29, "the refused block was counted as translated");
  assert.equal(state.notice, "One block was too long.");
  assert.equal(state.lastError, null, "a refused block turned a translated page into an error");

  // "Copy report" reads the last 20 blocks back from memory, as sent and as received.
  const report = (await command({ command: "report" })) as unknown as {
    displayMode: string | null;
    units: Array<{ sourceLanguage: string; targetLanguage: string; sent: string; received: string }>;
  };
  assert.equal(report.displayMode, "bilingual");
  assert.equal(report.units.length, 20);
  const last = report.units.at(-1);
  assert.match(last?.sent ?? "", /número 30 de/);
  assert.equal(last?.received, `EN ${last?.sent}`);
  assert.ok(report.units.every((unit) => unit.sourceLanguage === "es" && unit.targetLanguage === "en"));
});

test("a page that opts out as a whole is left alone and says so, and Translate anyway works once", async () => {
  answer = (fragments) => ({ ok: true, fragments: fragments.map((fragment) => `EN ${fragment}`), inferenceMs: 1 });
  await command({ command: "restore" });
  window.document.documentElement.setAttribute("translate", "no");
  window.document.body.innerHTML = `<p>Hola <span translate="no">Marca</span> y amigos de toda la ciudad.</p><p>Otro párrafo que traducir hoy mismo.</p>`;
  const translate = { command: "translate", targetLanguage: "en", displayMode: "bilingual", showOriginalOnHover: false, skipFormFields: true };
  type State = { translated: boolean; optedOut: boolean; blocksDone: number };
  const before = count("glossa:translate");
  const respected = (await command(translate)) as unknown as State;
  assert.equal(respected.optedOut, true, "the opt-out was not reported");
  assert.equal(respected.translated, false, "a page that never changed claims to be translated");
  assert.equal(count("glossa:translate"), before, "the engine was asked anyway");

  const anyway = (await command({ ...translate, overridePageOptOut: true })) as unknown as State;
  assert.equal(anyway.translated, true);
  assert.equal(anyway.optedOut, false);
  assert.equal(anyway.blocksDone, 2);
  const fragments = sent.filter((message) => message.type === "glossa:translate").flatMap((message) => message["fragments"] as string[]);
  assert.ok(
    fragments.some((fragment) => /<var data-glossa-hold="0"[^>]*>Marca<\/var>/.test(fragment)),
    `the span marked translate="no" inside the page was not held: ${JSON.stringify(fragments)}`
  );

  // The choice is not kept: after show original, a plain Translate respects the page again.
  await command({ command: "restore" });
  const again = (await command(translate)) as unknown as State;
  assert.equal(again.optedOut, true);
  assert.equal(again.translated, false);
  window.document.documentElement.removeAttribute("translate");
});

test("long blocks in another language on a page that declares one go through their own route, or are left alone", async () => {
  await command({ command: "restore" });
  window.document.documentElement.setAttribute("lang", "es");
  const english = (topic: string) =>
    `<p>This is a long English paragraph about ${topic}, quoted on a Spanish forum by a visitor who wrote it in their own language, and it carries more than enough letters for the detector to judge it with real confidence, which the short ones never do at all.</p>`;
  window.document.body.innerHTML = [
    "<p>La biblioteca abre todos los días desde las nueve.</p>",
    english("the library"),
    english("the museum"),
    english("the park"),
    "<p>Read the sign.</p>",
    "<p>El museo cierra los lunes por la tarde.</p>"
  ].join("");
  type State = { blocksTotal: number; blocksDone: number };
  const translate = (target: string) =>
    command({ command: "translate", targetLanguage: target, displayMode: "bilingual", showOriginalOnHover: false, skipFormFields: true }) as unknown as Promise<State>;
  const requests = () => sent.filter((message) => message.type === "glossa:translate");
  const sentFrom = (language: string, from: number) =>
    requests()
      .slice(from)
      .filter((message) => message["sourceLanguage"] === language)
      .flatMap((message) => message["fragments"] as string[]);

  // Into English: the English paragraphs already are, and only the Spanish (and the short line) go.
  let from = requests().length;
  const intoEnglish = await translate("en");
  assert.equal(intoEnglish.blocksTotal, 3, "the English paragraphs were counted as work");
  assert.equal(sentFrom("es", from).length, 3);
  assert.ok(sentFrom("es", from).some((fragment) => fragment.includes("Read the sign")), "a short block left the page's language");
  assert.ok(!sentFrom("es", from).some((fragment) => fragment.includes("quoted on a Spanish forum")), "an English paragraph went through the Spanish model");

  // Into German with no English to German model: the English paragraphs are left alone.
  await command({ command: "restore" });
  from = requests().length;
  const noRoute = await translate("de");
  assert.equal(noRoute.blocksTotal, 3);
  assert.equal(sentFrom("en", from).length, 0);

  // With one installed, they go through it.
  installedRoutes.add("en->de");
  await command({ command: "restore" });
  from = requests().length;
  const withRoute = await translate("de");
  assert.equal(withRoute.blocksTotal, 6);
  assert.equal(sentFrom("en", from).length, 3);
  assert.equal(sentFrom("es", from).length, 3);
  installedRoutes.clear();
  window.document.documentElement.removeAttribute("lang");
});
