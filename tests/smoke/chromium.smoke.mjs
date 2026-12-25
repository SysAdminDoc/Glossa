// Browser smoke: load the unpacked chrome-smoke build in headless Chromium, open a Spanish
// fixture page from a loopback server, drive the real popup, and check what the page became.
// Every run starts from a fresh profile: Chromium keeps the previous build's service worker alive
// in a reused profile, which makes the test exercise stale code. The price is one es->en model
// download (about 25 MB compressed) per run. Run with `npm run smoke` after
// `npm run build -- --smoke`.
import http from "node:http";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const extensionPath = path.join(root, "dist", "chrome-smoke");
const profileDir = path.join(root, ".tmp", "chromium-smoke-profile");
const fixtureDir = path.join(root, "tests", "fixtures");

function assert(condition, message) {
  if (!condition) throw new Error(`smoke: ${message}`);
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

async function serveFixtures() {
  const server = http.createServer(async (request, response) => {
    const file = path.join(fixtureDir, path.basename(new URL(request.url, "http://127.0.0.1").pathname));
    try {
      const body = await readFile(file);
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end("not found");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: server.address().port };
}

await rm(profileDir, { recursive: true, force: true });
await mkdir(profileDir, { recursive: true });
const { server, port } = await serveFixtures();
const started = Date.now();
// GLOSSA_CHROMIUM_PATH picks a specific Chromium binary. On a machine whose firewall denies
// outbound by default, a freshly downloaded Playwright build has no allow rule yet and every model
// request fails with ERR_NETWORK_ACCESS_DENIED; pointing at a build that does have one is the way
// through without touching the test itself.
const executablePath = process.env.GLOSSA_CHROMIUM_PATH;
const context = await chromium.launchPersistentContext(profileDir, {
  ...(executablePath ? { executablePath } : { channel: "chromium" }),
  headless: true,
  args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
});

const ALLOWED_HOSTS = new Set([
  "firefox.settings.services.mozilla.com",
  "firefox-settings-attachments.cdn.mozilla.net",
  "storage.googleapis.com"
]);
const seenHosts = [];
context.on("request", (request) => {
  const url = new URL(request.url());
  if (url.protocol === "chrome-extension:" || url.hostname === "127.0.0.1") return;
  if (!seenHosts.includes(url.hostname)) seenHosts.push(url.hostname);
});

try {
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 20_000 });
  const extensionId = new URL(worker.url()).host;
  console.info(`smoke: extension ${extensionId} loaded`);

  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}/es.html`, { waitUntil: "load" });
  const tabId = await worker.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    return tab?.id ?? null;
  }, `http://127.0.0.1:${port}/es.html`);
  assert(tabId, "fixture tab not found by the service worker");

  const cardsBefore = await page.$eval("#cards", (grid) => grid.querySelectorAll("a").length);
  assert(cardsBefore === 2, `fixture card grid should hold 2 anchors, found ${cardsBefore}`);

  // A glossary typed on the options page: one term kept as written, one always translated the
  // user's way. The box stores on leaving it, and shows back what was stored.
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  // The page fills its controls once its settings are read, the glossary box included, and typing
  // before that would be drawn over. The language list is filled in the same step.
  await options.waitForFunction(() => document.querySelectorAll("#target option").length > 1, null, { timeout: 30_000 });
  // The last two are checked where they land: the text box translation and the selection popover.
  await options.fill("#glossary", "plaza mayor\n\nbiblioteca municipal =  Glossa Library \nmartes = TUESDAY\ndomingos = SUNDAYS");
  await options.locator("#glossary").blur();
  await until(
    options,
    async () => (await chrome.storage.local.get("settings")).settings?.glossary?.length === 4,
    "the glossary was not stored as four terms"
  );
  // Stored first, shown back a moment after.
  const stored = "plaza mayor\nbiblioteca municipal = Glossa Library\nmartes = TUESDAY\ndomingos = SUNDAYS";
  await options.waitForFunction((expected) => document.getElementById("glossary")?.value === expected, stored, { timeout: 5_000 }).catch(() => undefined);
  const shownBack = await options.$eval("#glossary", (box) => box.value);
  assert(shownBack === stored, `the glossary box shows "${shownBack}"`);
  // Picking a pair to download says how good it is, both halves of a route through English included.
  await options.waitForFunction(() => document.querySelector("#install-to option[value='fr']") !== null, null, { timeout: 60_000 });
  await options.selectOption("#install-from", "es");
  await options.selectOption("#install-to", "fr");
  await options.waitForFunction(() => document.getElementById("install-quality")?.hidden === false, null, { timeout: 30_000 });
  const pairQuality = await options.$eval("#install-quality", (box) => ({ text: box.textContent ?? "", title: box.title }));
  console.info(`smoke: options quality for es -> fr "${pairQuality.text}"`);
  assert(/^Quality: /.test(pairQuality.text), `the options quality label reads "${pairQuality.text}"`);
  assert(
    /Spanish → English scores/.test(pairQuality.title) && /English → French scores/.test(pairQuality.title),
    `the pivot's figures are missing a half: "${pairQuality.title}"`
  );
  await options.close();

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html?tabId=${tabId}`);
  await popup.waitForSelector("#action:not([disabled])", { timeout: 60_000 });

  // Chromium grants the manifest's hosts at install, so the permission notice must be invisible.
  // `hidden` alone is not enough: a class that sets `display` overrides it.
  const notice = await popup.$eval("#grant-row", (row) => ({
    display: getComputedStyle(row).display,
    height: row.getBoundingClientRect().height
  }));
  assert(
    notice.display === "none" && notice.height === 0,
    `the model-host permission notice is visible with the hosts granted (display ${notice.display})`
  );

  const detected = await popup.$eval("#source", (select) => select.value);
  assert(detected === "es", `expected detected language es, got "${detected}"`);
  await popup.selectOption("#target", "en");
  await popup.waitForFunction(() => {
    const status = document.getElementById("status")?.textContent ?? "";
    return !status.includes("unavailable");
  }, null, { timeout: 60_000 });
  const label = await popup.$eval("#action", (button) => button.textContent);
  console.info(`smoke: action button reads "${label}"`);
  // Before the download, a word on how good the pair is, with Mozilla's figures behind it.
  await popup.waitForFunction(() => document.getElementById("quality")?.hidden === false, null, { timeout: 30_000 });
  const quality = await popup.$eval("#quality", (box) => ({ text: box.textContent ?? "", title: box.title }));
  console.info(`smoke: quality "${quality.text}" (${quality.title})`);
  assert(/^Quality: /.test(quality.text), `the quality label reads "${quality.text}"`);
  assert(/Spanish → English scores \d+\.\d on Mozilla's test set\. Google Translate scores \d+\.\d/.test(quality.title), `the quality figures read "${quality.title}"`);

  await popup.click("#action");
  // Closing the popup mid-download loses nothing: the download and the translation carry on in the
  // background, and the popup opened again shows the live bar, then the result, with no click.
  await popup.waitForFunction(() => /^Downloading /.test(document.getElementById("progress-text")?.textContent ?? ""), null, {
    timeout: 60_000
  });
  await popup.reload();
  // A broadcast can put the bar up before the popup has read the page back, so wait for the button.
  await popup.waitForFunction(
    () => ["Translating…", "Show original"].includes(document.getElementById("action")?.textContent ?? ""),
    null,
    { timeout: 60_000 }
  );
  const reopened = await popup.evaluate(() => ({
    hidden: document.getElementById("progress")?.hidden ?? true,
    text: document.getElementById("progress-text")?.textContent ?? "",
    button: document.getElementById("action")?.textContent ?? ""
  }));
  if (reopened.button === "Show original") {
    // On a fast connection the download and the page can both finish while the popup is loading.
    // There is no running download left to show, and the finished page is checked just below.
    console.info("smoke: the translation finished before the popup came back (live bar not exercised)");
  } else {
    console.info(`smoke: popup reopened mid-download shows "${reopened.text}" (button "${reopened.button}")`);
    assert(
      !reopened.hidden && reopened.button === "Translating…" && /^(Downloading|Verifying|Loading|Translat)/.test(reopened.text),
      `the reopened popup lost the running download: ${JSON.stringify(reopened)}`
    );
  }
  // A frame that finishes after the page puts the bar back up while it works, so the popup is done
  // when the button and the bar both say so.
  await popup.waitForFunction(
    () => document.getElementById("action")?.textContent === "Show original" && document.getElementById("progress")?.hidden === true,
    null,
    { timeout: 240_000 }
  );
  const status = await popup.$eval("#status", (element) => element.textContent);
  assert(/^Translated \d+ blocks/.test(status ?? ""), `the reopened popup did not report the finished page: "${status}"`);
  assert(await popup.$eval("#progress", (box) => box.hidden), "the progress bar stayed up after the page was translated");
  console.info(`smoke: popup status "${status}"`);

  // The intro paragraph must carry a bilingual block in English, and the original must survive.
  const intro = await page.$eval("#intro", (element) => ({
    original: element.childNodes[0]?.textContent ?? "",
    translation: element.querySelector("glossa-translation")?.textContent ?? "",
    unit: element.getAttribute("data-glossa-unit"),
    linkKept: Boolean(element.querySelector("glossa-translation a[href='#catalogo']"))
  }));
  console.info(`smoke: intro translation: ${intro.translation.trim().slice(0, 120)}`);
  assert(intro.unit === "bilingual", `intro unit state was ${intro.unit}`);
  assert(/biblioteca/.test(intro.original), "original Spanish text was removed");
  assert(/library/i.test(intro.translation), "intro translation does not mention the library");
  assert(intro.linkKept, "inline link was not preserved through translation");

  const title = await page.$eval("#title", (element) => element.querySelector("glossa-translation")?.textContent ?? "");
  assert(/welcome/i.test(title), `title translation was "${title}"`);
  // The glossary: its translation in place of the term, and a kept term exactly as written.
  assert(/\bGlossa Library\b/.test(title) && !/municipal/i.test(title), `the glossary translation was not used in the title: "${title}"`);
  const brandLine = await page.$eval("#brand", (element) => element.querySelector("glossa-translation")?.textContent ?? "");
  assert(/\bplaza mayor\b/.test(brandLine), `the kept glossary term did not survive: "${brandLine}"`);
  console.info(`smoke: glossary title "${title.trim()}", kept term "${brandLine.trim()}"`);

  const code = await page.$eval("#code", (element) => element.textContent);
  assert(code === 'const saludo = "hola mundo";', "pre block was modified");
  const brand = await page.$eval("#brand span[translate='no']", (element) => element.textContent);
  assert(brand === "Café Aurora", "translate=no span was modified");
  const room = await page.$eval("#rules .notranslate", (element) => element.textContent);
  assert(room === "Sala 3B", "notranslate element was modified");
  const inlineCode = await page.$eval("main p code", (element) => element.textContent);
  assert(inlineCode === "npm install", "inline code was modified");
  const codeLine = await page.$eval("main p code", (element) => element.closest("p")?.querySelector("glossa-translation")?.textContent ?? "");
  // Inline code travels as a placeholder the engine never reads, so where it lands in the sentence
  // is the model's choice. What is checked is that it came back whole, once, with a space on each
  // side: the engine drops the spaces around anything it copies through.
  assert(
    /(?:^|\s)npm install(?:\s|$)/.test(codeLine) && codeLine.split("npm install").length === 2,
    `inline code was lost or lost its spacing: "${codeLine}"`
  );
  console.info(`smoke: inline code line: ${codeLine.trim()}`);

  // Text inside a same-origin frame is text on the page. It has to be translated exactly once: a
  // broadcast that reaches the frame twice would leave two translations under one paragraph.
  const framed = await page.frameLocator("#frm").locator("#framed").evaluate((element) => ({
    blocks: element.querySelectorAll("glossa-translation").length,
    text: element.querySelector("glossa-translation")?.textContent ?? "",
    original: element.childNodes[0]?.textContent ?? ""
  }));
  console.info(`smoke: framed paragraph: ${framed.text.trim().slice(0, 70)}`);
  assert(framed.blocks === 1, `the framed paragraph carries ${framed.blocks} translations`);
  assert(/comment|reader/i.test(framed.text), `the frame was not translated: "${framed.text}"`);
  assert(/comentarios/i.test(framed.original), "the frame lost its original text");

  // Attributes a reader sees are translated too, and put back on restore. An option keeps what it
  // submits: translating its label must not change the value the form sends.
  const attrs = await page.evaluate(() => ({
    title: document.title,
    alt: document.getElementById("photo")?.getAttribute("alt") ?? "",
    placeholder: document.getElementById("search")?.getAttribute("placeholder") ?? "",
    ariaLabel: document.getElementById("search")?.getAttribute("aria-label") ?? "",
    linkTitle: document.getElementById("tip")?.getAttribute("title") ?? "",
    optionText: document.querySelector("#room option")?.textContent ?? "",
    optionValue: document.querySelector("#room option")?.value ?? "",
    typedValue: document.getElementById("search")?.value ?? ""
  }));
  console.info(`smoke: title "${attrs.title}", placeholder "${attrs.placeholder}", alt "${attrs.alt}"`);
  assert(/library|page|test/i.test(attrs.title), `the document title was not translated: "${attrs.title}"`);
  assert(/library|front/i.test(attrs.alt), `alt text was not translated: "${attrs.alt}"`);
  // The alt text carries the glossary too, with the space the engine drops around it put back.
  assert(/(^|\s)Glossa Library\b/.test(attrs.alt) && !/municipal/i.test(attrs.alt), `the glossary missed the alt text: "${attrs.alt}"`);
  assert(/search|catalog/i.test(attrs.placeholder), `placeholder was not translated: "${attrs.placeholder}"`);
  assert(/search|title/i.test(attrs.ariaLabel), `aria-label was not translated: "${attrs.ariaLabel}"`);
  assert(/hours|opening/i.test(attrs.linkTitle), `title attribute was not translated: "${attrs.linkTitle}"`);
  assert(/room|reading/i.test(attrs.optionText), `option label was not translated: "${attrs.optionText}"`);
  assert(
    attrs.optionValue === "Sala de lectura",
    `translating an option changed what the form submits: "${attrs.optionValue}"`
  );

  // An inline wrapper holding blocks must be walked into, not sent whole: a grid sent as one unit
  // comes back duplicated in bilingual mode and the anchor count doubles.
  const cards = await page.$eval("#cards", (grid) => ({
    anchors: grid.querySelectorAll("a").length,
    translatedNames: Array.from(grid.querySelectorAll(".name glossa-translation")).map((b) => b.textContent ?? ""),
    unitOnGrid: grid.getAttribute("data-glossa-unit")
  }));
  assert(cards.anchors === 2, `card grid anchors went from 2 to ${cards.anchors} after translation`);
  assert(cards.unitOnGrid === null, "the card grid itself was sent as one unit");
  assert(cards.translatedNames.length === 2, `expected 2 translated card names, got ${cards.translatedNames.length}`);

  // A paragraph that declares its own language is not part of the Spanish route. No Arabic model is
  // installed here, so it has to be left exactly as it was rather than pushed through es->en.
  const rtl = await page.$eval("#rtl", (element) => ({
    blocks: element.querySelectorAll("glossa-translation").length,
    unit: element.getAttribute("data-glossa-unit"),
    text: element.textContent ?? ""
  }));
  assert(rtl.blocks === 0, `the Arabic paragraph was translated through the Spanish route (${rtl.blocks} blocks)`);
  assert(rtl.unit === null, `the Arabic paragraph was marked as a unit (${rtl.unit})`);
  assert(rtl.text.trim() === "هذا النص مكتوب باللغة العربية.", "the Arabic text changed");

  // A url, an email address and a reference number have to come back byte for byte, spacing and all.
  const contact = await page.$eval("#contact glossa-translation", (block) => block.textContent ?? "");
  console.info(`smoke: contact line: ${contact}`);
  for (const literal of ["info@ejemplo.es", "https://ejemplo.es/catalogo?sala=3", "2026123456"]) {
    assert(contact.includes(literal), `"${literal}" did not survive translation: "${contact}"`);
  }
  assert(!contact.includes("ejemplo. es"), `a protected literal was split: "${contact}"`);

  // An address the page split across an inline tag travels as one placeholder with the tag inside.
  const split = await page.$eval("#split glossa-translation", (block) => ({
    text: block.textContent ?? "",
    bold: block.querySelector("b")?.textContent ?? null
  }));
  console.info(`smoke: split address: ${split.text}`);
  assert(split.text.includes("https://ejemplo.es/descargas"), `the split address did not survive translation: "${split.text}"`);
  assert(split.bold === "es", `the <b> inside the split address was lost: ${JSON.stringify(split)}`);

  // Soft hyphens are invisible on the page, but the engine reads them as characters.
  const shy = await page.$eval("#shy glossa-translation", (block) => block.textContent ?? "");
  console.info(`smoke: soft-hyphen paragraph: ${shy}`);
  assert(/library/i.test(shy), `the soft-hyphen paragraph was not translated: "${shy}"`);
  assert(!/[­Ã]/.test(shy), `the soft-hyphen paragraph came back with artefacts: "${shy}"`);

  const shadow = await page.evaluate(() => {
    const root = document.getElementById("host")?.shadowRoot;
    const block = root?.querySelector("glossa-translation");
    return { text: block?.textContent ?? "", display: block ? getComputedStyle(block).display : "" };
  });
  assert(/shadow/i.test(shadow.text), `shadow root text was not translated: "${shadow.text}"`);
  assert(shadow.display === "block", `shadow root translation is not styled as a block (display: ${shadow.display})`);

  // A closed root is out of the page's reach, and was out of Glossa's until it asked the extension
  // DOM API for it.
  const closed = await page.evaluate(() => {
    const block = window.glossaClosedRoot?.querySelector("glossa-translation");
    return { text: block?.textContent ?? "", display: block ? getComputedStyle(block).display : "" };
  });
  console.info(`smoke: closed shadow root: ${closed.text.trim()}`);
  assert(/paragraph|hidden|component/i.test(closed.text), `the closed shadow root was not translated: "${closed.text}"`);
  assert(closed.display === "block", `the closed root's translation is not styled as a block (display: ${closed.display})`);

  // Dynamic content. Four kinds of change at once: a node added, a `hidden` paragraph revealed, the
  // text of a translated unit replaced in place, and a `<details>` panel opened. The observer has to
  // catch all four, and the edited unit must end up with exactly one translation, not two.
  await page.evaluate(() => {
    const late = document.getElementById("late");
    late.hidden = false;
    const fresh = document.createElement("p");
    fresh.id = "dynamic";
    fresh.textContent = "Este párrafo se añadió después de la traducción.";
    document.querySelector("main").append(fresh);
    document.getElementById("edited").firstChild.data = "Ahora este párrafo dice algo completamente distinto.";
    document.getElementById("det").open = true;
  });
  await page.waitForFunction(
    () => document.querySelector("#dynamic glossa-translation")?.textContent?.length > 0,
    null,
    { timeout: 120_000 }
  );
  const dynamic = await page.$eval("#dynamic glossa-translation", (element) => element.textContent);
  console.info(`smoke: dynamic paragraph: ${dynamic}`);
  assert(/paragraph|added/i.test(dynamic), "dynamic paragraph translation looks wrong");

  await page.waitForFunction(() => document.querySelector("#late glossa-translation")?.textContent?.length > 0, null, {
    timeout: 120_000
  });

  await page.waitForFunction(
    () => /different|says/i.test(document.querySelector("#edited glossa-translation")?.textContent ?? ""),
    null,
    { timeout: 120_000 }
  );
  const edited = await page.$eval("#edited", (element) => ({
    blocks: element.querySelectorAll("glossa-translation").length,
    original: element.firstChild?.textContent ?? "",
    translation: element.querySelector("glossa-translation")?.textContent ?? ""
  }));
  console.info(`smoke: edited paragraph: ${edited.translation}`);
  assert(edited.blocks === 1, `edited paragraph carries ${edited.blocks} translation blocks`);
  assert(/completamente distinto/.test(edited.original), "edited paragraph lost its new source text");

  await page.waitForFunction(() => document.querySelector("#panel glossa-translation")?.textContent?.length > 0, null, {
    timeout: 120_000
  });
  const panel = await page.$eval("#panel", (element) => element.querySelectorAll("glossa-translation").length);
  assert(panel === 1, `opened details panel carries ${panel} translation blocks`);

  // A page that rewrites a tooltip or its own title after translation owns them again: the new text
  // is translated, and restoring later leaves the page's latest value where the page put it.
  await page.evaluate(() => {
    document.getElementById("tip").setAttribute("title", "Consulta las salas disponibles hoy");
    document.title = "Página nueva de la biblioteca";
  });
  await page.waitForFunction(
    () => /room|available/i.test(document.getElementById("tip")?.getAttribute("title") ?? ""),
    null,
    { timeout: 120_000 }
  );
  await page.waitForFunction(() => !/Página/.test(document.title) && document.title.length > 0, null, {
    timeout: 120_000
  });
  console.info(`smoke: rewritten tooltip "${await page.$eval("#tip", (a) => a.getAttribute("title"))}", title "${await page.title()}"`);

  // The engine must never be handed its own output. Insert a copy of a finished translation next to
  // a fresh Spanish paragraph: the Spanish one is the positive control that proves the observer ran
  // at all, and the copy must come out with no translation block under it.
  await page.evaluate(() => {
    const main = document.querySelector("main");
    const echo = document.createElement("p");
    echo.id = "echo";
    echo.textContent = document.querySelector("#intro glossa-translation").textContent;
    const control = document.createElement("p");
    control.id = "control";
    control.textContent = "Este párrafo de control está escrito en español y debe traducirse.";
    main.append(echo, control);
  });
  await page.waitForFunction(
    () => document.querySelector("#control glossa-translation")?.textContent?.length > 0,
    null,
    { timeout: 120_000 }
  );
  const echoed = await page.$eval("#echo", (element) => ({
    blocks: element.querySelectorAll("glossa-translation").length,
    unit: element.getAttribute("data-glossa-unit")
  }));
  assert(echoed.blocks === 0, `a copy of our own translation was translated again (${echoed.blocks} blocks)`);
  assert(echoed.unit === null, `a copy of our own translation was marked as a unit (${echoed.unit})`);

  // Restore must leave no trace.
  await popup.click("#action");
  await popup.waitForFunction(() => document.getElementById("action")?.textContent === "Translate page", null, {
    timeout: 30_000
  });
  const leftovers = await page.evaluate(() => ({
    blocks: document.querySelectorAll("glossa-translation").length,
    units: document.querySelectorAll("[data-glossa-unit]").length,
    intro: document.getElementById("intro")?.textContent ?? "",
    anchors: document.querySelectorAll("#cards a").length
  }));
  assert(leftovers.anchors === 2, `restore left ${leftovers.anchors} card anchors instead of 2`);
  const framedAfter = await page
    .frameLocator("#frm")
    .locator("#framed")
    .evaluate((element) => element.querySelectorAll("glossa-translation").length);
  assert(framedAfter === 0, `restore left ${framedAfter} translations inside the frame`);
  const restoredAttrs = await page.evaluate(() => ({
    title: document.title,
    placeholder: document.getElementById("search")?.getAttribute("placeholder") ?? "",
    optionText: document.querySelector("#room option")?.textContent ?? "",
    markers: document.querySelectorAll("[data-glossa-was-placeholder], [data-glossa-was-title], [data-glossa-label]").length
  }));
  assert(/Página nueva de la biblioteca/.test(restoredAttrs.title), `restore left the title translated: "${restoredAttrs.title}"`);
  assert(
    restoredAttrs.placeholder === "Buscar en el catálogo",
    `restore left the placeholder translated: "${restoredAttrs.placeholder}"`
  );
  assert(restoredAttrs.optionText === "Sala de lectura", `restore left the option translated: "${restoredAttrs.optionText}"`);
  assert(restoredAttrs.markers === 0, `restore left ${restoredAttrs.markers} attribute markers behind`);
  assert(leftovers.blocks === 0 && leftovers.units === 0, `restore left ${leftovers.blocks} blocks and ${leftovers.units} units`);
  assert(/consultar el catálogo en línea/.test(leftovers.intro), "restore did not bring the original paragraph back");

  // Replace mode has to put the translation into the page's own elements. A copy would look the
  // same and behave differently: this listener is on the element the page created, and it has to
  // still fire after the paragraph has been translated in place.
  await page.evaluate(() => {
    const link = document.querySelector("#intro a");
    window.__glossaClicks = 0;
    link.addEventListener("click", (event) => {
      event.preventDefault();
      window.__glossaClicks++;
    });
    link.dataset.glossaProbe = "1";
  });
  await popup.click("#mode-replace");
  await popup.click("#action");
  await popup.waitForFunction(() => document.getElementById("action")?.textContent === "Show original", null, {
    timeout: 240_000
  });
  const replaced = await page.evaluate(() => {
    const link = document.querySelector("#intro a");
    link?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    return {
      sameNode: link?.dataset.glossaProbe === "1",
      clicks: window.__glossaClicks,
      text: link?.textContent ?? "",
      leftoverIds: document.querySelectorAll("[data-glossa-id]").length,
      unit: document.getElementById("intro")?.getAttribute("data-glossa-unit")
    };
  });
  console.info(`smoke: replace mode link "${replaced.text}", listener fired ${replaced.clicks} time(s)`);
  assert(replaced.unit === "replaced", `intro was ${replaced.unit} in replace mode`);
  assert(replaced.sameNode, "the page's own link was swapped for a copy");
  assert(replaced.clicks === 1, "the link's click listener did not survive replace mode");
  assert(/catalog/i.test(replaced.text), `the link text was not translated: "${replaced.text}"`);
  assert(replaced.leftoverIds === 0, `${replaced.leftoverIds} elements were left numbered`);

  // The page edits a word of a block translated in place. That is the translation with an edit in
  // it, not text in the page's language: it must not go back to the engine, and show original has
  // no original with the edit in it to give back, so it leaves the block and says so.
  const editedTitle = await page.evaluate(() => {
    const title = document.getElementById("title");
    const first = title?.firstChild;
    if (first?.nodeType === Node.TEXT_NODE) first.data = "Hello again, welcome to the ";
    return title?.textContent ?? "";
  });
  await page.waitForTimeout(1_500);
  const afterEdit = await page.$eval("#title", (title) => ({ text: title.textContent ?? "", unit: title.getAttribute("data-glossa-unit") }));
  console.info(`smoke: the page edited a replaced block to "${afterEdit.text}"`);
  assert(/^Hello again, welcome to the /.test(editedTitle), `the edit did not land where expected: "${editedTitle}"`);
  assert(afterEdit.text === editedTitle && afterEdit.unit === "replaced", `the edited block was translated again: ${JSON.stringify(afterEdit)}`);

  await popup.click("#action");
  await popup.waitForFunction(() => document.getElementById("action")?.textContent === "Translate page", null, {
    timeout: 30_000
  });
  // The button follows the page's own report, which can land before the click's answer has written
  // the status, so wait for the line the translation left to be replaced.
  await popup.waitForFunction(() => !/^Translated \d+ blocks/.test(document.getElementById("status")?.textContent ?? ""), null, {
    timeout: 30_000
  });
  const restoredStatus = await popup.$eval("#status", (status) => status.textContent ?? "");
  const keptTitle = await page.$eval("#title", (title) => ({ text: title.textContent ?? "", unit: title.getAttribute("data-glossa-unit") }));
  console.info(`smoke: show original says "${restoredStatus}"`);
  assert(/stay as they are \(1\)/.test(restoredStatus), `show original did not say it left the edited block: "${restoredStatus}"`);
  assert(keptTitle.text === editedTitle && keptTitle.unit === "kept", `the edited block was not left as the page made it: ${JSON.stringify(keptTitle)}`);
  const restoredLink = await page.$eval("#intro a", (link) => ({
    same: link.dataset.glossaProbe === "1",
    text: link.textContent ?? ""
  }));
  assert(restoredLink.same, "restore replaced the page's link with a copy");
  assert(/catálogo/.test(restoredLink.text), `restore left the link translated: "${restoredLink.text}"`);
  await popup.click("#mode-bilingual");

  // Settings have to change behaviour, not just persist. With the default on, an editable block is
  // left alone; with it off, the same block is translated. Anything else means a dead control.
  const editableDefault = await page.$eval("#editable", (element) => element.querySelectorAll("glossa-translation").length);
  assert(editableDefault === 0, "an editable block was translated while the skip setting was on");

  await worker.evaluate(async () => {
    const stored = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings: { ...stored.settings, skipFormFields: false } });
  });
  await popup.click("#action");
  await popup.waitForFunction(() => document.getElementById("action")?.textContent === "Show original", null, {
    timeout: 240_000
  });
  await page.waitForFunction(() => document.querySelectorAll("#editable glossa-translation").length === 1, null, {
    timeout: 120_000
  });
  const editableOff = await page.$eval("#editable glossa-translation", (block) => block.textContent ?? "");
  console.info(`smoke: editable block with the skip off: ${editableOff}`);
  assert(/edit/i.test(editableOff), `editable block translation looks wrong: "${editableOff}"`);

  // And a "never" rule for this host turns the whole thing off, with the reason in the popup.
  await popup.click("#action");
  await popup.waitForFunction(() => document.getElementById("action")?.textContent === "Translate page", null, {
    timeout: 30_000
  });
  await worker.evaluate(async (host) => {
    const stored = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings: { ...stored.settings, siteRules: { [host]: "never" } } });
  }, "127.0.0.1");
  await popup.reload();
  await popup.waitForFunction(
    () => document.getElementById("action")?.textContent === "Turned off for this page",
    null,
    { timeout: 30_000 }
  );
  const blockedStatus = await popup.$eval("#status", (element) => element.textContent ?? "");
  console.info(`smoke: blocked status "${blockedStatus}"`);
  assert(/127\.0\.0\.1/.test(blockedStatus), `the popup did not name the blocked host: "${blockedStatus}"`);
  assert(await popup.$eval("#action", (button) => button.disabled), "the action button stayed enabled on a never host");
  const afterRule = await page.evaluate(() => document.querySelectorAll("glossa-translation").length);
  assert(afterRule === 0, `a never host still carried ${afterRule} translations`);

  // An "always" rule has to translate on its own, with no popup and no click. The smoke build holds
  // a loopback host permission, which is what such a rule needs on a real site.
  await worker.evaluate(async (host) => {
    const stored = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings: { ...stored.settings, siteRules: { [host]: "always" } } });
  }, "127.0.0.1");
  const auto = await context.newPage();
  await auto.goto(`http://127.0.0.1:${port}/es.html`, { waitUntil: "load" });
  await auto.waitForFunction(
    () => (document.querySelector("#intro glossa-translation")?.textContent ?? "").length > 0,
    null,
    { timeout: 120_000 }
  );
  const autoText = await auto.$eval("#intro glossa-translation", (block) => block.textContent ?? "");
  console.info(`smoke: always-rule page translated itself: ${autoText.trim().slice(0, 80)}`);
  assert(/library/i.test(autoText), `automatic translation looks wrong: "${autoText}"`);
  await auto.close();

  // A language to always translate does the same on a site with no rule of its own (#3).
  const setAlways = (languages, siteRules) =>
    worker.evaluate(
      async ([list, rules]) => {
        const stored = await chrome.storage.local.get("settings");
        await chrome.storage.local.set({ settings: { ...stored.settings, siteRules: rules, alwaysTranslateLanguages: list } });
      },
      [languages, siteRules]
    );
  await setAlways(["es"], {});
  const byLanguage = await context.newPage();
  await byLanguage.goto(`http://127.0.0.1:${port}/es.html`, { waitUntil: "load" });
  await byLanguage.waitForFunction(
    () => (document.querySelector("#intro glossa-translation")?.textContent ?? "").length > 0,
    null,
    { timeout: 120_000 }
  );
  const byLanguageText = await byLanguage.$eval("#intro glossa-translation", (block) => block.textContent ?? "");
  console.info(`smoke: a page in an always-translated language translated itself: ${byLanguageText.trim().slice(0, 80)}`);
  assert(/library/i.test(byLanguageText), `translation by language looks wrong: "${byLanguageText}"`);
  await byLanguage.close();

  // A page in any other language is looked at and left exactly as it loaded, and so is one on a
  // site with a "never" rule, which is not even looked at.
  const untouched = async (label, wantInjected) => {
    const quiet = await context.newPage();
    const url = `http://127.0.0.1:${port}/es.html?${label}`;
    await quiet.goto(url, { waitUntil: "load" });
    // Long enough for the check to have run: the page that does translate starts well inside this.
    await quiet.waitForTimeout(4000);
    const state = await worker.evaluate(async (pageUrl) => {
      const [tab] = await chrome.tabs.query({ url: pageUrl });
      return tab?.id === undefined
        ? null
        : chrome.tabs.sendMessage(tab.id, { type: "glossa:page-command", command: "status" }, { frameId: 0 }).catch(() => null);
    }, url);
    const blocks = await quiet.evaluate(() => document.querySelectorAll("glossa-translation").length);
    console.info(`smoke: ${label}: ${blocks} translations, content script ${state?.injected ? `in, page read as ${state.detectedLanguage}` : "not in"}`);
    assert(blocks === 0, `${label}: the page was translated (${blocks} blocks)`);
    assert(Boolean(state?.injected) === wantInjected, `${label}: the content script was ${state?.injected ? "" : "not "}injected`);
    if (wantInjected) assert(state.detectedLanguage === "es" && !state.translating, `${label}: the page was not simply read: ${JSON.stringify(state)}`);
    await quiet.close();
  };
  await setAlways(["fr"], {});
  await untouched("another-language", true);
  await setAlways(["es"], { "127.0.0.1": "never" });
  await untouched("never-site", false);
  // Back to what the rest of this run was written against.
  await setAlways([], { "127.0.0.1": "always" });

  // A page with no prose must be reported as undetectable rather than guessed at. This is where
  // most wrong verdicts come from: a wall of numbers, dates and urls that CLD will happily label.
  const numbers = await context.newPage();
  await numbers.goto(`http://127.0.0.1:${port}/numbers.html`, { waitUntil: "load" });
  const numbersTabId = await worker.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    return tab?.id ?? null;
  }, `http://127.0.0.1:${port}/numbers.html`);
  const numbersPopup = await context.newPage();
  await numbersPopup.goto(`chrome-extension://${extensionId}/popup.html?tabId=${numbersTabId}`);
  await numbersPopup.waitForFunction(
    () => (document.getElementById("action")?.textContent ?? "") !== "Checking page…",
    null,
    { timeout: 60_000 }
  );
  const numbersLabel = await numbersPopup.$eval("#action", (button) => button.textContent);
  const numbersSource = await numbersPopup.$eval("#source", (select) => select.value);
  console.info(`smoke: a page of numbers reads "${numbersLabel}" with source "${numbersSource}"`);
  assert(numbersSource === "", `a page of numbers was detected as "${numbersSource}"`);
  assert(
    numbersLabel === "Choose the page language",
    `a page of numbers was offered for translation ("${numbersLabel}")`
  );
  // Choosing a language by hand is a decision, not a guess: it has to be remembered for the host.
  await numbersPopup.selectOption("#source", "es");
  await numbersPopup.waitForTimeout(500);
  await numbersPopup.close();

  const numbersPopupAgain = await context.newPage();
  await numbersPopupAgain.goto(`chrome-extension://${extensionId}/popup.html?tabId=${numbersTabId}`);
  await numbersPopupAgain.waitForFunction(
    () => (document.getElementById("source")?.value ?? "") !== "",
    null,
    { timeout: 30_000 }
  );
  const remembered = await numbersPopupAgain.$eval("#source", (select) => select.value);
  console.info(`smoke: the popup reopened with source "${remembered}"`);
  assert(remembered === "es", `the manual language choice was not remembered (got "${remembered}")`);
  await numbersPopupAgain.close();
  await numbers.close();
  // Every fixture shares this host, so the remembered choice cannot be left behind.
  await worker.evaluate(async () => {
    const stored = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings: { ...stored.settings, sourceLanguages: {} } });
  });

  // Composing in one language and sending in another: the field the user right-clicked in is
  // translated in place. The context menu itself cannot be driven from automation, so the command
  // it sends is sent directly, after a real right-click has told the page which field is meant.
  await page.dispatchEvent("#message", "contextmenu");
  await worker.evaluate(async (id) => {
    await chrome.tabs.sendMessage(id, {
      type: "glossa:page-command",
      command: "translate-field",
      targetLanguage: "en"
    });
  }, tabId);
  await page.waitForFunction(
    () => !/^Hola/.test(document.getElementById("message")?.value ?? ""),
    null,
    { timeout: 120_000 }
  );
  const field = await page.$eval("#message", (element) => element.value);
  console.info(`smoke: the field now reads: ${field}`);
  assert(/reading room|book|room/i.test(field), `the field was not translated: "${field}"`);
  assert(/(^|\s)TUESDAY\b/.test(field), `the glossary missed the text box: "${field}"`);
  await page.keyboard.press("Escape");

  // The selection offer is off by default, and stays off until the setting is on.
  await page.evaluate(() => {
    const target = document.getElementById("brand");
    const range = document.createRange();
    range.selectNodeContents(target.firstChild);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.waitForTimeout(600);
  assert(
    (await page.$(".glossa-selection-button")) === null,
    "a selection offered a button while the setting was off"
  );

  await worker.evaluate(async () => {
    const stored = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings: { ...stored.settings, selectionPopup: true } });
  });
  await page.evaluate(() => {
    const target = document.getElementById("brand");
    const range = document.createRange();
    range.selectNodeContents(target.firstChild);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.waitForSelector(".glossa-selection-button", { timeout: 10_000 });
  const offer = await page.$eval(".glossa-selection-button", (button) => {
    const rect = button.getBoundingClientRect();
    return { text: button.textContent ?? "", height: rect.height, parentIsRoot: button.parentElement === document.documentElement };
  });
  console.info(`smoke: selection offer reads "${offer.text}"`);
  assert(offer.height >= 24, `the selection offer is ${offer.height} px tall`);
  assert(offer.parentIsRoot, "the selection offer was inserted into the page's own content");
  await page.click(".glossa-selection-button");
  await page.waitForFunction(
    () => {
      const body = document.querySelector(".glossa-popover-body");
      return body && body.textContent && !body.textContent.includes("…");
    },
    null,
    { timeout: 120_000 }
  );
  const fromOffer = await page.$eval(".glossa-popover-body", (body) => body.textContent ?? "");
  console.info(`smoke: the offer translated: ${fromOffer.trim().slice(0, 50)}`);
  assert(fromOffer.trim().length > 0, "the selection offer produced nothing");
  await page.keyboard.press("Escape");
  await worker.evaluate(async () => {
    const stored = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings: { ...stored.settings, selectionPopup: false } });
  });

  // The selection popover floats over the page, so it has to behave: dismissible with Escape, a
  // close target big enough to hit, clear of the text it explains, and outside any editor.
  await page.evaluate(() => {
    const target = document.getElementById("intro");
    const range = document.createRange();
    range.selectNodeContents(target.firstChild);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    window.__editableBefore = document.getElementById("editable").innerHTML;
  });
  await worker.evaluate(async (id) => {
    await chrome.tabs.sendMessage(id, {
      type: "glossa:page-command",
      command: "translate-selection",
      targetLanguage: "en"
    });
  }, tabId);
  await page.waitForFunction(
    () => {
      const body = document.querySelector(".glossa-popover-body");
      return body && body.textContent && !body.textContent.includes("…");
    },
    null,
    { timeout: 120_000 }
  );
  const popover = await page.evaluate(() => {
    const box = document.querySelector(".glossa-popover");
    const close = document.querySelector(".glossa-popover-close");
    const rect = box.getBoundingClientRect();
    const closeRect = close.getBoundingClientRect();
    const selectionRect = window.getSelection().getRangeAt(0).getBoundingClientRect();
    const overlaps =
      rect.left < selectionRect.right &&
      rect.right > selectionRect.left &&
      rect.top < selectionRect.bottom &&
      rect.bottom > selectionRect.top;
    return {
      text: document.querySelector(".glossa-popover-body").textContent ?? "",
      insideEditor: Boolean(document.querySelector("#editable .glossa-popover")),
      parentIsRoot: box.parentElement === document.documentElement,
      closeWidth: closeRect.width,
      closeHeight: closeRect.height,
      overlaps,
      editableUnchanged: document.getElementById("editable").innerHTML === window.__editableBefore
    };
  });
  console.info(`smoke: selection popover says: ${popover.text.trim().slice(0, 60)}`);
  assert(/library/i.test(popover.text), `the selection was not translated: "${popover.text}"`);
  assert(/(^|\s)SUNDAYS\b/.test(popover.text), `the glossary missed the selection: "${popover.text}"`);
  assert(popover.parentIsRoot && !popover.insideEditor, "the popover was inserted inside the page's content");
  assert(popover.editableUnchanged, "the popover changed the editable region's content");
  assert(
    popover.closeWidth >= 24 && popover.closeHeight >= 24,
    `the close control is ${popover.closeWidth}x${popover.closeHeight}, under the 24 px minimum`
  );
  assert(!popover.overlaps, "the popover covers the selection it is explaining");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.querySelector(".glossa-popover") === null, null, { timeout: 5_000 });
  console.info("smoke: Escape closed the popover");

  // Escape while the engine is still working has to keep the popover closed when the answer lands.
  await page.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector("main"));
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  // With the pivot run on, French needs a model this profile does not have yet, which holds the
  // "Translating…" note open long enough to press Escape inside it. Without it the answer is usually
  // back before Escape can land, and the check says so instead of pretending.
  const lateTarget = process.env.GLOSSA_SMOKE_PIVOT === "1" ? "fr" : "en";
  const late = worker.evaluate(
    async ([id, target]) => {
      await chrome.tabs.sendMessage(id, { type: "glossa:page-command", command: "translate-selection", targetLanguage: target });
    },
    [tabId, lateTarget]
  );
  const sawTranslating = await page
    .waitForFunction(() => (document.querySelector(".glossa-popover-body")?.textContent ?? "").includes("…"), null, {
      timeout: 5_000
    })
    .then(
      () => true,
      () => false
    );
  if (sawTranslating) {
    await page.keyboard.press("Escape");
    await late;
    await page.waitForTimeout(300);
    assert((await page.$(".glossa-popover")) === null, "the popover came back after Escape once the translation finished");
    console.info("smoke: Escape during translation kept the popover closed");
  } else {
    await late;
    console.info("smoke: the translation finished before Escape could be pressed (not exercised)");
    await page.keyboard.press("Escape");
  }

  // A pair with no direct model goes through English, which means two models and two passes inside
  // the engine. It costs another model download, so it runs when asked for rather than every time.
  if (process.env.GLOSSA_SMOKE_PIVOT === "1") {
    // No site rule, or the new tab translates itself to English before the pivot test can ask for
    // French.
    await worker.evaluate(async () => {
      const stored = await chrome.storage.local.get("settings");
      await chrome.storage.local.set({ settings: { ...stored.settings, siteRules: {} } });
    });
    const pivotPage = await context.newPage();
    await pivotPage.goto(`http://127.0.0.1:${port}/es.html`, { waitUntil: "load" });
    // Several tabs share this URL by now, and query returns all of them: the new one is last.
    const pivotTabId = await worker.evaluate(async (url) => {
      const tabs = await chrome.tabs.query({ url });
      return tabs[tabs.length - 1]?.id ?? null;
    }, `http://127.0.0.1:${port}/es.html`);
    assert(pivotTabId, "the pivot tab was not found");
    const pivotPopup = await context.newPage();
    await pivotPopup.goto(`chrome-extension://${extensionId}/popup.html?tabId=${pivotTabId}`);
    await pivotPopup.waitForSelector("#action:not([disabled])", { timeout: 60_000 });
    await pivotPopup.selectOption("#target", "fr");
    // Wait for the route check for French itself. Waiting on the button alone passed on the button
    // state left over from the English route, and then read a status line that was not about French.
    const announced = await pivotPopup
      .waitForFunction(() => /through English/i.test(document.getElementById("status")?.textContent ?? ""), null, {
        timeout: 60_000
      })
      .then(
        () => true,
        () => false
      );
    const pivotLabel = await pivotPopup.$eval("#action", (button) => button.textContent);
    const pivotStatus = await pivotPopup.$eval("#status", (element) => element.textContent ?? "");
    console.info(`smoke: es->fr reads "${pivotLabel}" (${pivotStatus})`);
    assert(announced, `the pivot route was not announced: "${pivotStatus}"`);
    await pivotPopup.click("#action");
    await pivotPopup.waitForFunction(() => document.getElementById("action")?.textContent === "Show original", null, {
      timeout: 600_000
    });
    const french = await pivotPage.$eval("#intro glossa-translation", (block) => block.textContent ?? "");
    console.info(`smoke: es->fr intro: ${french.trim().slice(0, 80)}`);
    assert(/biblioth|ouvert/i.test(french), `the pivot translation does not look French: "${french}"`);
    await pivotPopup.close();
    await pivotPage.close();
  }

  // Network audit: every request Playwright saw from the extension must go to a model host.
  // Requests from the offscreen document are not always surfaced by Playwright, so this is a
  // guard on what is observable, not a proof of the whole picture. The proof is the manifest:
  // the extension holds host permissions for those two hosts and nothing else.
  const offenders = seenHosts.filter((host) => !ALLOWED_HOSTS.has(host));
  console.info(`smoke: extension requests went to ${JSON.stringify(seenHosts)}`);
  assert(offenders.length === 0, `unexpected network hosts: ${offenders.join(", ")}`);

  console.info(`smoke: PASS in ${((Date.now() - started) / 1000).toFixed(1)}s`);
} finally {
  await context.close();
  server.close();
}
