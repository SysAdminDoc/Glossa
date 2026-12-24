// Layout smoke: each page in tests/fixtures/layout/ reproduces a layout another translator broke,
// and says through data attributes what translating it may not change:
//   data-layout-anchor      keeps its horizontal place and width (within 2 px)
//   data-layout-contain     holds everything inside it horizontally (nothing sticks out further than before)
//   data-layout-keep        comes out byte for byte as it went in, Glossa's own attributes aside
//   data-layout-structure   keeps the same elements inside it, in the same order (translated or not)
//   data-layout-translated  ends up translated, or inside a block that was
// and no page may gain a horizontal scrollbar. Every fixture is translated in both display modes
// and restored in between. Downloads the es->en model once. Run with `npm run smoke:layout`.
import http from "node:http";
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const extensionPath = path.join(root, "dist", "chrome-smoke");
const profileDir = path.join(root, ".tmp", "layout-smoke-profile");
const fixtureDir = path.join(root, "tests", "fixtures", "layout");
const TOLERANCE_PX = 2;

const failures = [];
const check = (condition, message) => {
  if (!condition) failures.push(message);
};

const server = http.createServer(async (request, response) => {
  const name = path.basename(new URL(request.url, "http://127.0.0.1").pathname);
  try {
    const body = await readFile(path.join(fixtureDir, name));
    response.writeHead(200, { "content-type": name.endsWith(".css") ? "text/css" : "text/html; charset=utf-8" });
    response.end(body);
  } catch {
    response.writeHead(404);
    response.end("not found");
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const fixtures = (await readdir(fixtureDir)).filter((name) => name.endsWith(".html")).sort();

await rm(profileDir, { recursive: true, force: true });
await mkdir(profileDir, { recursive: true });
const executablePath = process.env.GLOSSA_CHROMIUM_PATH;
const context = await chromium.launchPersistentContext(profileDir, {
  ...(executablePath ? { executablePath } : { channel: "chromium" }),
  headless: true,
  viewport: { width: 1100, height: 900 },
  args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
});

// Everything a fixture promises, read off the page as it is now.
function measure() {
  const box = (element) => {
    const rect = element.getBoundingClientRect();
    return { left: Math.round(rect.left), width: Math.round(rect.width) };
  };
  const strip = (html) => html.replace(/ data-glossa-[a-z-]+="[^"]*"/g, "");
  const spill = (container) => {
    const outer = container.getBoundingClientRect();
    let worst = 0;
    for (const element of container.querySelectorAll("*")) {
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      worst = Math.max(worst, rect.right - outer.right, outer.left - rect.left);
    }
    return Math.round(worst);
  };
  // The copies bilingual mode shows under a block repeat the page's markup; only the page counts.
  const all = (selector) => Array.from(document.querySelectorAll(selector)).filter((element) => !element.closest("glossa-translation"));
  return {
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    anchors: all("[data-layout-anchor]").map(box),
    spill: all("[data-layout-contain]").map(spill),
    keep: all("[data-layout-keep]").map((element) => strip(element.outerHTML)),
    structure: all("[data-layout-structure]").map((element) =>
      Array.from(element.querySelectorAll("*"))
        .filter((child) => !child.closest("glossa-translation"))
        .map((child) => child.tagName)
        .join(",")
    ),
    texts: all("[data-layout-translated]").map((element) => ({
      text: (element.textContent ?? "").replace(/\s+/g, " ").trim(),
      // A block the engine answered for. Bilingual mode leaves the element's own text alone.
      done: Boolean(element.closest('[data-glossa-unit="bilingual"], [data-glossa-unit="replaced"]'))
    }))
  };
}

function compare(fixture, mode, before, after) {
  const where = `${fixture} (${mode})`;
  check(after.overflow <= Math.max(before.overflow, 0), `${where}: the page gained ${after.overflow} px of horizontal scroll`);
  after.anchors.forEach((box, index) => {
    const was = before.anchors[index];
    check(
      Math.abs(box.left - was.left) <= TOLERANCE_PX && Math.abs(box.width - was.width) <= TOLERANCE_PX,
      `${where}: anchor ${index} moved from ${JSON.stringify(was)} to ${JSON.stringify(box)}`
    );
  });
  after.spill.forEach((spill, index) => {
    check(spill <= Math.max(before.spill[index], 0) + TOLERANCE_PX, `${where}: something sticks ${spill} px out of container ${index}`);
  });
  after.keep.forEach((html, index) => check(html === before.keep[index], `${where}: kept element ${index} changed:\n  ${before.keep[index]}\n  ${html}`));
  after.structure.forEach((shape, index) => check(shape === before.structure[index], `${where}: the elements inside ${index} changed: ${before.structure[index]} became ${shape}`));
  after.texts.forEach((entry, index) => {
    check(entry.done || entry.text !== before.texts[index].text, `${where}: "${before.texts[index].text}" was not translated`);
  });
}

try {
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 20_000 });
  const extensionId = new URL(worker.url()).host;
  const ui = await context.newPage();
  await ui.goto(`chrome-extension://${extensionId}/options.html`);
  const send = (message) => ui.evaluate((m) => chrome.runtime.sendMessage(m), message);
  const setMode = (displayMode) =>
    ui.evaluate(async (mode) => {
      const { settings } = await chrome.storage.local.get("settings");
      await chrome.storage.local.set({ settings: { ...(settings ?? {}), displayMode: mode } });
    }, displayMode);

  const page = await context.newPage();
  for (const fixture of fixtures) {
    const url = `http://127.0.0.1:${port}/${fixture}`;
    await page.goto(url, { waitUntil: "load" });
    const tabId = await worker.evaluate(async (target) => (await chrome.tabs.query({ url: target }))[0]?.id ?? null, url);
    const before = await page.evaluate(measure);
    for (const mode of ["bilingual", "replace"]) {
      await setMode(mode);
      const state = await send({ type: "glossa:translate-page", tabId, targetLanguage: "en", sourceLanguage: "es" });
      check(state?.translated === true && !state.lastError, `${fixture} (${mode}): translation failed: ${JSON.stringify(state)}`);
      compare(fixture, mode, before, await page.evaluate(measure));
      await send({ type: "glossa:restore-page", tabId });
      const restored = await page.evaluate(measure);
      check(JSON.stringify(restored.keep) === JSON.stringify(before.keep), `${fixture} (${mode}): show original changed a kept element`);
    }
    console.info(`smoke:layout: ${fixture} checked`);
  }
  await setMode("bilingual");
  if (failures.length > 0) {
    console.error(`smoke:layout: ${failures.length} problem(s):\n- ${failures.join("\n- ")}`);
    process.exitCode = 1;
  } else {
    console.info(`smoke:layout: PASS, ${fixtures.length} fixtures in both display modes`);
  }
} finally {
  await context.close();
  server.close();
}
