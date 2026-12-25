// Chrome engine smoke: Chrome's built-in Translator ships only in branded Chrome (138 or later, on a
// desktop that meets its disk and GPU gate), so this drives installed Chrome rather than Playwright's
// Chromium. The chrome-smoke build is switched to the Chrome engine, the real popup downloads the
// pack from a real click and translates the Spanish fixture, and the run fails if anything reaches
// one of Mozilla's hosts.
//
// Branded Chrome has ignored --load-extension since 137, and Playwright passes it
// --disable-extensions by default. So that default is dropped, the browser gets
// --enable-unsafe-extension-debugging, and the extension goes in through CDP's
// Extensions.loadUnpacked. Run with `npm run smoke:chrome-engine`.
import http from "node:http";
import os from "node:os";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const extensionPath = path.join(root, "dist", "chrome-smoke");
const fixtureDir = path.join(root, "tests", "fixtures");
const english = JSON.parse(await readFile(path.join(root, "src", "extension", "_locales", "en", "messages.json"), "utf8"));
const MOZILLA = /(^|\.)mozilla\.(com|net)$|moz-fx-translations/;

const RESOURCES = `performance.getEntriesByType("resource").map((entry) => entry.name)`;

function assert(condition, message) {
  if (!condition) throw new Error(`smoke:chrome-engine: ${message}`);
}

// Polls an async check inside a page. waitForFunction is no use for one: the promise an async
// predicate returns is truthy, so that wait ends at once.
async function until(target, check, message, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (!(await target.evaluate(check))) {
    assert(Date.now() < deadline, message);
    await target.waitForTimeout(100);
  }
}

function isMozilla(url) {
  try {
    return MOZILLA.test(new URL(url).hostname) || MOZILLA.test(url);
  } catch {
    return false;
  }
}

const server = http.createServer(async (request, response) => {
  try {
    const body = await readFile(path.join(fixtureDir, path.basename(new URL(request.url, "http://127.0.0.1").pathname)));
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(body);
  } catch {
    response.writeHead(404);
    response.end("not found");
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
// A fresh profile every run: a reused one would already hold the pack and skip the download path.
const profileDir = await mkdtemp(path.join(os.tmpdir(), "glossa-chrome-engine-"));
const started = Date.now();
const context = await chromium.launchPersistentContext(profileDir, {
  channel: "chrome",
  headless: true,
  // Playwright's --disable-component-update stops all of Chrome's component traffic, and the packs
  // are components (no request at all in the net log, 2026-12-07).
  ignoreDefaultArgs: ["--disable-extensions", "--disable-component-update"],
  args: ["--enable-unsafe-extension-debugging"]
});
const seen = [];
context.on("request", (request) => seen.push(request.url()));

// Evaluate inside the offscreen document, which Playwright hands out no page object for.
const browserSession = await context.browser().newBrowserCDPSession();
let nextMessage = 1;
const waiting = new Map();
browserSession.on("Target.receivedMessageFromTarget", ({ message }) => {
  const parsed = JSON.parse(message);
  waiting.get(parsed.id)?.(parsed);
  waiting.delete(parsed.id);
});
async function inOffscreen(expression) {
  const { targetInfos } = await browserSession.send("Target.getTargets");
  const target = targetInfos.find((info) => info.url.endsWith("/offscreen.html"));
  if (!target) return null;
  const { sessionId } = await browserSession.send("Target.attachToTarget", { targetId: target.targetId, flatten: false });
  const id = nextMessage++;
  const reply = new Promise((resolve) => waiting.set(id, resolve));
  await browserSession.send("Target.sendMessageToTarget", {
    sessionId,
    message: JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } })
  });
  return (await reply).result?.result?.value ?? null;
}

try {
  const { id: extensionId } = await browserSession.send("Extensions.loadUnpacked", { path: extensionPath });
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 20_000 });
  console.info(`smoke:chrome-engine: extension ${extensionId} loaded into ${context.browser().version()}`);

  // Switched before anything asks the engine a question. Opened with Bergamot selected, the options
  // page lists Bergamot's languages from Mozilla's catalog, which is right for Bergamot and would
  // make the no-Mozilla check at the end prove nothing. From here on the whole run must be clean,
  // the options page included.
  // With a glossary term, which Chrome's translator has to hand back as written too.
  await worker.evaluate(async () => {
    const { settings } = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({
      settings: { ...(settings ?? {}), engine: "chrome", glossary: [{ term: "plaza mayor", translation: "" }] }
    });
  });
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  // The page fills its controls once its settings are read; the language list comes in that step.
  await options.waitForFunction(() => document.querySelectorAll("#target option").length > 1, null, { timeout: 30_000 });
  const offered = await options.evaluate(() => ({
    translator: typeof self.Translator,
    hidden: document.getElementById("engine-field")?.hidden ?? null,
    value: document.getElementById("engine")?.value ?? null
  }));
  assert(offered.translator === "function", "this Chrome exposes no Translator API (needs Chrome 138+ on a qualifying desktop)");
  assert(offered.hidden === false, "the engine choice is hidden although the browser has the API");
  assert(offered.value === "chrome", `the engine choice shows "${offered.value}" instead of the stored setting`);
  // Opened with Chrome's engine selected, the options page has asked Mozilla for nothing. Read once
  // its list of models has come back, so a request still on its way is not missed.
  await options.waitForFunction(
    (loading) => {
      const text = document.getElementById("catalog-status")?.textContent ?? "";
      return text !== "" && text !== loading;
    },
    english.optionsCatalogLoading.message,
    { timeout: 30_000 }
  );
  const openedWithChrome = ((await inOffscreen(RESOURCES)) ?? []).filter(isMozilla);
  assert(openedWithChrome.length === 0, `the options page reached Mozilla's hosts with Chrome's engine selected: ${openedWithChrome.join(", ")}`);
  // The control stores what it shows, in both directions. Picking Bergamot lists its languages from
  // Mozilla's catalog at once, which is right for Bergamot. That request is waited for and set
  // aside, so the check at the end reads only what happened with Chrome's engine selected.
  await options.selectOption("#engine", "bergamot");
  await until(options, async () => (await chrome.storage.local.get("settings")).settings?.engine === "bergamot", "picking Bergamot was not stored");
  for (let waited = 0; waited < 30_000 && !((await inOffscreen(RESOURCES)) ?? []).some(isMozilla); waited += 250) {
    await options.waitForTimeout(250);
  }
  await options.selectOption("#engine", "chrome");
  await until(options, async () => (await chrome.storage.local.get("settings")).settings?.engine === "chrome", "picking Chrome's engine was not stored");
  await inOffscreen("performance.clearResourceTimings()");
  await options.close();
  console.info("smoke:chrome-engine: the options page offers the engine choice and stores it");

  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}/es.html`, { waitUntil: "load" });
  const tabId = await worker.evaluate(async (url) => (await chrome.tabs.query({ url }))[0]?.id ?? null, `http://127.0.0.1:${port}/es.html`);
  assert(tabId, "fixture tab not found by the service worker");

  let popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html?tabId=${tabId}`);
  const downloadLabel = english.popupChromeDownloadAndTranslate.message;
  await popup.waitForFunction((label) => document.getElementById("action")?.textContent === label, downloadLabel, {
    timeout: 60_000
  });
  const status = await popup.$eval("#status", (element) => element.textContent);
  assert(/Spanish → English/.test(status ?? ""), `the popup did not name the pack it will download: "${status}"`);
  console.info(`smoke:chrome-engine: popup offers "${downloadLabel}" (${status})`);

  // A real click: the gesture Chrome requires before it downloads a pack. The popup hands the page
  // over once the download is under way, and is closed right then, the way a reader clicks away:
  // the translation must not depend on it staying open.
  await popup.click("#action");
  await page.waitForFunction(() => document.querySelector("[data-glossa-unit='pending']") !== null, null, { timeout: 120_000 });
  // Its requests are read now, for the no-Mozilla check at the end; its timeline goes with it. So is
  // how far the pack had got: the offscreen document cannot say, Chrome reports "downloadable" there
  // until the pack is on disk.
  const closing = await popup.evaluate(() => ({
    fetches: performance.getEntriesByType("resource").map((entry) => entry.name),
    progress: document.getElementById("progress-text")?.textContent ?? ""
  }));
  const closedPopupFetches = closing.fetches;
  await popup.close();
  // The handoff comes as soon as the engine's document has taken the download on, so the pack is
  // still coming. A popup that held the page until the pack arrived fails here.
  const percent = /language pack: (\d+)/.exec(closing.progress)?.[1];
  assert(
    percent !== undefined && Number(percent) < 100,
    `the page was handed over only after the download ("${closing.progress}")`
  );
  console.info(`smoke:chrome-engine: popup closed with the pack at ${percent}%`);
  // Polled on a timer: once the popup's tab is closed, headless Chrome stops running the default
  // requestAnimationFrame polling on this page, and the wait never looks again (2026-09-23).
  await page.waitForFunction(
    () => Array.from(document.querySelectorAll("glossa-translation")).some((node) => /library/i.test(node.textContent ?? "")),
    null,
    { timeout: 300_000, polling: 500 }
  );
  const sample = await page.$eval("glossa-translation", (node) => node.textContent);
  console.info(`smoke:chrome-engine: page translated through Chrome's engine ("${sample}")`);
  // Opened again, the popup reads the finished page back.
  popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html?tabId=${tabId}`);
  await popup.waitForFunction(() => /Show original/.test(document.getElementById("action")?.textContent ?? ""), null, {
    timeout: 60_000
  });

  // Markup survives: the fixture's inline link is still a link inside its translation.
  const linked = await page.evaluate(() =>
    Array.from(document.querySelectorAll("glossa-translation")).some((node) => node.querySelector("a") !== null)
  );
  assert(linked, "inline links were lost in the translation");

  // Addresses and reference numbers travel as `var` placeholders that Bergamot copies verbatim.
  // Chrome's translator has to hand them back intact too, or they come back translated or gone.
  const contact = await page.$eval("#contact glossa-translation", (node) => node.textContent ?? "");
  for (const literal of ["info@ejemplo.es", "https://ejemplo.es/catalogo?sala=3", "2026123456"]) {
    assert(contact.includes(literal), `"${literal}" did not survive Chrome's translation: "${contact}"`);
  }
  console.info(`smoke:chrome-engine: protected text kept ("${contact.trim().slice(0, 90)}")`);

  // The same for an address the page split across an inline tag: it travels as one placeholder
  // with the tag inside, and both have to come back.
  const split = await page.$eval("#split glossa-translation", (node) => ({
    text: node.textContent ?? "",
    bold: node.querySelector("b")?.textContent ?? null
  }));
  assert(split.text.includes("https://ejemplo.es/descargas"), `the split address did not survive: "${split.text}"`);
  assert(split.bold === "es", `the <b> inside the split address was lost: ${JSON.stringify(split)}`);
  console.info(`smoke:chrome-engine: split address kept ("${split.text.trim()}")`);

  const brand = await page.$eval("#brand glossa-translation", (node) => node.textContent ?? "");
  assert(/\bplaza mayor\b/.test(brand), `the glossary term did not survive Chrome's translation: "${brand}"`);
  console.info(`smoke:chrome-engine: glossary term kept ("${brand.trim()}")`);

  // With the pack on disk, a later translation needs no gesture: restore, then translate again from
  // the worker, which is how an "always" site and the context menu reach the engine.
  await popup.click("#action");
  await page.waitForFunction(() => document.querySelectorAll("glossa-translation").length === 0, null, { timeout: 30_000 });
  const again = await popup.evaluate(
    async (tab) => chrome.runtime.sendMessage({ type: "glossa:translate-page", tabId: tab }),
    tabId
  );
  assert(again?.translated === true && !again.lastError, `a translation without a gesture failed: ${JSON.stringify(again)}`);
  console.info(`smoke:chrome-engine: translated again with no gesture (${again.blocksDone} blocks)`);

  // Nothing may have gone to Mozilla. Page and popup requests are visible to Playwright; the
  // offscreen document is where the model store lives, so its own resource timeline is read too.
  const offscreenFetches = await inOffscreen(RESOURCES);
  // The document closes itself after 15 idle seconds, and a timeline that is gone reads as clean.
  assert(offscreenFetches !== null, "the offscreen document was gone before its requests could be read");
  const popupFetches = await popup.evaluate(() => performance.getEntriesByType("resource").map((entry) => entry.name));
  const offending = [
    ...seen.map((url) => ["page", url]),
    ...offscreenFetches.map((url) => ["offscreen", url]),
    ...popupFetches.map((url) => ["popup", url]),
    ...closedPopupFetches.map((url) => ["first popup", url])
  ].filter(([, url]) => isMozilla(url));
  assert(
    offending.length === 0,
    `requests reached Mozilla's hosts: ${offending.map(([where, url]) => `${where} ${url}`).join(", ")}`
  );
  console.info(
    `smoke:chrome-engine: no request to Mozilla (${seen.length} page requests, ${offscreenFetches.length} offscreen, ${popupFetches.length + closedPopupFetches.length} popup)`
  );
  console.info(`smoke:chrome-engine: passed in ${Math.round((Date.now() - started) / 1000)} s`);
} finally {
  await context.close();
  server.close();
  await rm(profileDir, { recursive: true, force: true });
}
