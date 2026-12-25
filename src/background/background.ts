import { api, hasOffscreenApi } from "../shared/api.ts";
import { normalizeLanguageTag } from "../shared/catalog.ts";
import {
  ENGINE_TARGET,
  type DistributiveOmit,
  isEngineRequest,
  isGlossaMessage,
  type DetectBlocksRequest,
  type DetectBlocksResponse,
  type DetectRequest,
  type DetectResponse,
  type EngineRequest,
  type EngineResponse,
  type PageCommand,
  type PageState,
  type PageStatusResponse,
  type RouteStatus,
  type TranslateRequest,
  type TranslateResponse,
  type UiRequest
} from "../shared/messages.ts";
import { activeEngine, autoTranslateTrigger, blockedReason, catalogMaxAgeMs, hostOf, isAlwaysTranslated, loadSettings, translatesEveryPage } from "../shared/settings.ts";
import { languageName, t } from "../shared/i18n.ts";
import { EngineHost } from "../engine/engine-host.ts";
import { CHROME_NEEDS_DOWNLOAD, CHROME_PACK_UNDELIVERED, CHROME_TOO_LONG, CHROME_UNAVAILABLE } from "../engine/chrome-translator.ts";

// Background: routes messages between the content script, the UI pages, and the engine. On Chrome
// this is a service worker and the engine sits in an offscreen document; on Firefox this is a
// persistent-enough event page that hosts the engine directly.

const MENU_TRANSLATE_PAGE = "glossa-translate-page";
const MENU_TRANSLATE_SELECTION = "glossa-translate-selection";
const MENU_TRANSLATE_FIELD = "glossa-translate-field";
const localEngine: EngineHost | null = hasOffscreenApi ? null : new EngineHost();
let creating: Promise<void> | null = null;

// ---- engine bridge ----

// Chrome only. The label is what the Firefox build drops (esbuild `dropLabels`), so that bundle
// carries no call to an API Firefox does not have, which is what AMO's linter refuses. Firefox
// hosts the engine in its background page and never needs a second document.
async function ensureEngineHostDocument(): Promise<void> {
  CHROME_ONLY: {
    if (creating) return creating;
    // getContexts below is the check that matters; `creating` only collapses concurrent callers.
    creating = (async () => {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT]
      });
      if (contexts.length > 0) return;
      await chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons: [chrome.offscreen.Reason.WORKERS],
        justification: "Runs the on-device translation engine in a Web Worker"
      });
    })().finally(() => {
      creating = null;
    });
    return creating;
  }
}

async function engineCall<T>(request: DistributiveOmit<EngineRequest, "target">): Promise<T> {
  // The engine host cannot read settings on Chrome, so the one setting that changes which catalog
  // records are usable rides along with the request.
  const settings = await loadSettings();
  const full = {
    target: ENGINE_TARGET,
    experimental: settings.experimentalModels,
    catalogMaxAgeMs: catalogMaxAgeMs(settings),
    idleMs: settings.engineIdleSeconds * 1000,
    engine: activeEngine(settings, hasOffscreenApi),
    ...(activeEngine(settings, hasOffscreenApi) === "libretranslate"
      ? { libre: { url: settings.libreUrl, apiKey: settings.libreApiKey } }
      : {}),
    // Where the catalog and the model files come from, when the user runs a mirror of their own.
    ...(settings.mirrorUrl ? { mirror: settings.mirrorUrl } : {}),
    ...request
  } as EngineRequest;
  if (localEngine) {
    return (await localEngine.handle(full)) as T;
  }
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    // Inside the loop: the document can go away between attempts. It closes itself when the engine
    // has been idle, and a request that arrives just as it does gets a closed port rather than an
    // answer. Asking for it again here is what makes that recoverable.
    await ensureEngineHostDocument();
    try {
      const response = (await api.runtime.sendMessage(full)) as EngineResponse | undefined;
      if (!response) throw new Error("The engine did not answer");
      if (!response.ok) throw new Error(response.error);
      return response.result as T;
    } catch (error) {
      lastError = error;
      const text = error instanceof Error ? error.message : String(error);
      // Booting, gone, or closing under us. Anything else is the engine's own answer and stands.
      if (!/Receiving end does not exist|did not answer|message port closed|context invalidated/i.test(text)) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

// ---- content script plumbing ----

// Content inside a frame is content: comment widgets, documentation viewers and mail bodies all live
// in one. Injecting into every frame the extension may touch, and then talking to each frame by id,
// is what keeps a frame's text from being missed and what keeps it from being translated twice: a
// broadcast to a tab answers from whichever frame replies first, which is not something to build on.
async function ensureContentScript(tabId: number): Promise<number[]> {
  let frames: number[] = [];
  try {
    await api.scripting.insertCSS({ target: { tabId, allFrames: true }, files: ["content.css"] });
    const results = await api.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["content.js"] });
    frames = results.map((result) => result.frameId ?? 0);
  } catch {
    // A tab whose subframes are out of reach still has a main frame worth translating.
    await api.scripting.insertCSS({ target: { tabId }, files: ["content.css"] });
    await api.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    frames = [TOP_FRAME];
  }
  if (!frames.includes(TOP_FRAME)) frames.unshift(TOP_FRAME);
  return frames;
}

const TOP_FRAME = 0;

async function sendToTab<T>(tabId: number, message: PageCommand, frameId = TOP_FRAME): Promise<T | undefined> {
  try {
    return (await api.tabs.sendMessage(tabId, message, { frameId })) as T;
  } catch {
    return undefined;
  }
}

// The same command to every frame, with the answers merged into one picture of the tab. A frame
// that does not answer (cross-origin, already gone, never injected) is simply not counted.
async function sendToFrames(tabId: number, message: PageCommand, frames: number[]): Promise<PageState | undefined> {
  const states = await Promise.all(frames.map((frameId) => sendToTab<PageState>(tabId, message, frameId)));
  return mergeStates(states.filter((state): state is PageState => Boolean(state?.injected)));
}

function mergeStates(states: PageState[]): PageState | undefined {
  const top = states[0];
  if (!top) return undefined;
  return {
    ...top,
    translated: states.some((state) => state.translated),
    translating: states.some((state) => state.translating),
    blocksTotal: states.reduce((sum, state) => sum + state.blocksTotal, 0),
    blocksDone: states.reduce((sum, state) => sum + state.blocksDone, 0),
    lastError: states.find((state) => state.lastError)?.lastError ?? null,
    notice: states.find((state) => state.notice)?.notice ?? null,
    unrestored: states.reduce((sum, state) => sum + (state.unrestored ?? 0), 0)
  };
}

async function translatePage(
  tabId: number,
  targetOverride?: string,
  sourceOverride?: string,
  overridePageOptOut = false
): Promise<PageState | undefined> {
  const settings = await loadSettings();
  let url: string | null = null;
  try {
    url = (await api.tabs.get(tabId)).url ?? null;
  } catch {
    url = null;
  }
  // A "never" rule for the host means exactly that: nothing is injected and nothing is sent.
  const ruleBlock = blockedReason(settings, url, null, languageName);
  if (ruleBlock) {
    const current = await sendToTab<PageState>(tabId, { type: "glossa:page-command", command: "status" });
    return current ? { ...current, lastError: ruleBlock } : undefined;
  }
  const frames = await ensureContentScript(tabId);
  const command: PageCommand = {
    type: "glossa:page-command",
    command: "translate",
    targetLanguage: targetOverride ?? settings.targetLanguage,
    displayMode: settings.displayMode,
    showOriginalOnHover: settings.showOriginalOnHover,
    skipFormFields: settings.skipFormFields,
    mainContentFirst: settings.mainContentFirst,
    ...(sourceOverride ? { sourceLanguage: sourceOverride } : {}),
    ...(overridePageOptOut ? { overridePageOptOut: true } : {})
  };
  return sendToFrames(tabId, command, frames);
}

async function detectLanguage(request: DetectRequest): Promise<DetectResponse> {
  const fromHtml = normalizeLanguageTag(request.htmlLang);
  // An empty sample means the page holds no prose to judge. Guessing from a handful of characters
  // is where most wrong verdicts come from, so say nothing and let the user choose.
  if (!request.sample.trim()) {
    return { language: fromHtml, confident: false };
  }
  try {
    const result = await api.i18n.detectLanguage(request.sample);
    const best = result.languages
      .map((entry) => ({ language: normalizeLanguageTag(entry.language), percentage: entry.percentage }))
      .filter((entry): entry is { language: string; percentage: number } => entry.language !== null)
      .sort((a, b) => b.percentage - a.percentage)[0];
    if (!best) return { language: fromHtml, confident: false };
    // Two independent signals agreeing is worth more than one confident detector: CLD is reliable
    // on long prose and wrong often enough on short or mixed pages.
    // Two signals agreeing is worth more than one confident detector, but not when the detector is
    // barely picking a side: 51 percent against 49 is not evidence, whatever the page declares.
    const agrees = fromHtml !== null && fromHtml === best.language;
    if (agrees && best.percentage >= 50) return { language: best.language, confident: true };
    if (result.isReliable && best.percentage >= 70) {
      return { language: best.language, confident: true };
    }
    // Unsure: offer the page's own declaration if it has one, and mark it as a guess either way.
    return { language: fromHtml ?? best.language, confident: false };
  } catch {
    // Detection is best effort; the html lang attribute is the fallback.
  }
  return { language: fromHtml, confident: false };
}

// One block at a time, with no page declaration to lean on, so only a verdict the detector is sure
// of counts: anything less leaves the block with the page's language, which is what happened before.
async function detectBlocks(request: DetectBlocksRequest): Promise<DetectBlocksResponse> {
  const languages = await Promise.all(
    request.samples.map(async (sample) => {
      try {
        const result = await api.i18n.detectLanguage(sample);
        const best = result.languages
          .map((entry) => ({ language: normalizeLanguageTag(entry.language), percentage: entry.percentage }))
          .filter((entry): entry is { language: string; percentage: number } => entry.language !== null)
          .sort((a, b) => b.percentage - a.percentage)[0];
        return best && result.isReliable && best.percentage >= 70 ? best.language : null;
      } catch {
        return null;
      }
    })
  );
  return { languages };
}

async function translateFragments(request: TranslateRequest): Promise<TranslateResponse> {
  try {
    const result = await engineCall<{ fragments: string[]; inferenceMs: number; notice?: string }>({
      type: "translate",
      sourceLanguage: request.sourceLanguage,
      targetLanguage: request.targetLanguage,
      fragments: request.fragments
    });
    return {
      ok: true,
      fragments: result.fragments,
      inferenceMs: result.inferenceMs,
      ...(result.notice ? { notice: engineErrorText(result.notice) } : {})
    };
  } catch (error) {
    return { ok: false, error: engineErrorText(error) };
  }
}

// The offscreen document has no chrome.i18n, so Chrome's engine reports its expected failures
// as codes and they are worded here.
function engineErrorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  if (text === CHROME_NEEDS_DOWNLOAD) return t("pageChromeNeedsDownload");
  if (text === CHROME_UNAVAILABLE) return t("pageChromeUnavailable");
  if (text === CHROME_TOO_LONG) return t("pageChromeTooLong");
  if (text === CHROME_PACK_UNDELIVERED) return t("pageChromePackUndelivered");
  return text;
}

async function pageStatus(tabId: number): Promise<PageStatusResponse> {
  const settings = await loadSettings();
  let url: string | null = null;
  try {
    url = (await api.tabs.get(tabId)).url ?? null;
  } catch {
    url = null;
  }
  // A host the user turned Glossa off for is never touched, not even to detect its language.
  const hostBlock = blockedReason(settings, url, null, languageName);
  if (hostBlock) {
    return { page: { injected: false, url, reason: "site-never" }, route: null, blocked: hostBlock };
  }
  // Opening the popup is the user gesture that grants activeTab, so the content script can go in
  // now and detect the page language before anything is translated.
  let injectError: string | null = null;
  let frames: number[] = [TOP_FRAME];
  if (url && /^(https?|file):/.test(url)) {
    try {
      frames = await ensureContentScript(tabId);
    } catch (error) {
      // Browser-internal or store pages refuse injection; the popup shows the reason.
      injectError = error instanceof Error ? error.message : String(error);
    }
  }
  const page = await sendToFrames(tabId, { type: "glossa:page-command", command: "status" }, frames);
  if (!page) {
    const reason = injectError ?? (url && /^(https?|file):/.test(url) ? "not-injected" : "unsupported-page");
    return { page: { injected: false, url, reason }, route: null, blocked: null };
  }
  const source = page.detectedLanguage;
  const target = page.targetLanguage ?? settings.targetLanguage;
  // A page in a language the user reads is detected but never offered.
  const blocked = blockedReason(settings, url, source, languageName);
  const route = source && source !== target && !blocked
    ? await engineCall<PageStatusResponse["route"]>({ type: "route-status", sourceLanguage: source, targetLanguage: target })
    : null;
  return { page, route, blocked };
}

async function handleUiRequest(request: UiRequest): Promise<unknown> {
  switch (request.type) {
    case "glossa:page-status":
      return pageStatus(request.tabId);
    case "glossa:translate-page":
      return translatePage(request.tabId, request.targetLanguage, request.sourceLanguage, request.overridePageOptOut === true);
    case "glossa:restore-page": {
      const frames = await ensureContentScript(request.tabId);
      return sendToFrames(request.tabId, { type: "glossa:page-command", command: "restore" }, frames);
    }
    case "glossa:translate-selection": {
      const settings = await loadSettings();
      await ensureContentScript(request.tabId);
      return sendToTab(request.tabId, {
        type: "glossa:page-command",
        command: "translate-selection",
        targetLanguage: settings.targetLanguage
      });
    }
    case "glossa:translate-field": {
      const settings = await loadSettings();
      await ensureContentScript(request.tabId);
      return sendToTab(request.tabId, {
        type: "glossa:page-command",
        command: "translate-field",
        targetLanguage: settings.targetLanguage
      });
    }
    // The top frame's blocks only, and no injection: a page Glossa never ran on has nothing to report.
    case "glossa:page-report":
      return sendToTab(request.tabId, { type: "glossa:page-command", command: "report" });
    case "glossa:models:list":
      return engineCall({ type: "models-list" });
    case "glossa:models:install":
      return engineCall({ type: "ensure-route", sourceLanguage: request.sourceLanguage, targetLanguage: request.targetLanguage });
    case "glossa:models:cancel":
      return engineCall({ type: "models-cancel", pairKey: request.pairKey });
    case "glossa:models:downloads":
      return engineCall({ type: "models-downloads" });
    case "glossa:models:reset-source":
      return engineCall({ type: "models-reset-source" });
    case "glossa:models:delete":
      return engineCall({ type: "models-delete", pairKey: request.pairKey });
    case "glossa:catalog:refresh":
      return engineCall({ type: "catalog-refresh" });
    case "glossa:route-status":
      return engineCall({ type: "route-status", sourceLanguage: request.sourceLanguage, targetLanguage: request.targetLanguage });
    case "glossa:chrome-pack":
      return engineCall({ type: "chrome-pack", sourceLanguage: request.sourceLanguage, targetLanguage: request.targetLanguage });
  }
}

api.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  // Engine traffic is answered by the offscreen document on Chrome, or by the local host on
  // Firefox where this listener is the only one.
  if (isEngineRequest(message)) {
    if (!localEngine) return false;
    localEngine
      .handle(message)
      .then((result) => sendResponse({ ok: true, result } satisfies EngineResponse))
      .catch((error: unknown) =>
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) } satisfies EngineResponse)
      );
    return true;
  }
  if (!isGlossaMessage(message)) return false;

  let work: Promise<unknown>;
  if (message.type === "glossa:detect") {
    work = detectLanguage(message as DetectRequest);
  } else if (message.type === "glossa:detect-blocks") {
    work = detectBlocks(message as DetectBlocksRequest);
  } else if (message.type === "glossa:translate") {
    work = translateFragments(message as TranslateRequest);
  } else if (message.type === "glossa:page-state") {
    // A content script reporting state; nothing to do beyond a badge.
    const state = (message as unknown as { state: PageState }).state;
    const tabId = sender.tab?.id;
    if (tabId !== undefined) void updateBadge(tabId, state);
    return false;
  } else if (message.type === "glossa:progress") {
    return false;
  } else {
    work = handleUiRequest(message as UiRequest);
  }
  work.then(sendResponse, (error: unknown) => {
    sendResponse({ ok: false, error: engineErrorText(error) });
  });
  return true;
});

async function updateBadge(tabId: number, state: PageState): Promise<void> {
  try {
    const text = state.translating ? "…" : state.translated ? "✓" : "";
    await api.action.setBadgeText({ tabId, text });
    await api.action.setBadgeBackgroundColor({ tabId, color: "#7c6cf2" });
  } catch {
    // The tab may already be gone.
  }
}

// ---- automatic translation ----

// A host with an "always" rule translates itself on load, and so does a page in a language the user
// asked to always translate (#3), and, with automatic translation on, any page in a language they
// don't read. Reading that page needs a host permission for it, which is optional and granted from
// the options page or the popup, so nothing happens on a site the user has not opted into. Detection
// runs first, so a page in a language they read is left alone.
const ALL_SITES = { origins: ["<all_urls>"] };

async function maybeAutoTranslate(tabId: number, url: string | null): Promise<void> {
  if (!url || !/^https?:/.test(url)) return;
  const settings = await loadSettings();
  const host = hostOf(url);
  const trigger = autoTranslateTrigger(settings, url);
  if (!host || !trigger) return;
  let allowed = false;
  try {
    // A match pattern carries no port, so the origin cannot be used as one: a page on
    // http://127.0.0.1:8080 has to be asked about as http://127.0.0.1/*.
    const parsed = new URL(url);
    allowed = await api.permissions.contains({ origins: [`${parsed.protocol}//${parsed.hostname}/*`] });
  } catch {
    allowed = false;
  }
  if (!allowed) return;
  // A language the user chose for this host by hand applies here too, and matters more here than in
  // the popup: there is no popup in this path to correct a bad guess.
  let source = settings.sourceLanguages[host];
  if (trigger === "language") {
    // Here the page's language is the whole question, so it is answered before anything else is
    // asked: a page in some other language ends at this check, with no model looked up and the
    // engine left asleep. The popup's order applies, a sure detection first and the language
    // picked for the host by hand over a guess.
    let page: PageState | undefined;
    try {
      await ensureContentScript(tabId);
      page = await sendToTab<PageState>(tabId, { type: "glossa:page-command", command: "status" });
    } catch {
      return;
    }
    if (!page?.injected) return;
    const language = page.confident ? page.detectedLanguage : (source ?? null);
    if (!isAlwaysTranslated(settings, language, true)) {
      if (!language || !translatesEveryPage(settings, language, true)) return;
      // Every page means the all-sites grant the switch asks for. A site allowed one at a time
      // for an "always" rule doesn't turn this on.
      if (!(await api.permissions.contains(ALL_SITES).catch(() => false))) return;
      // A language no model reaches stays as it is, quietly, rather than ending in an error on a
      // page nobody asked to translate.
      const route = await engineCall<RouteStatus>({ type: "route-status", sourceLanguage: language, targetLanguage: settings.targetLanguage }).catch(() => null);
      if (!route?.hops) return;
    }
    // A detection that sure needs no help, and each frame keeps its own.
    if (page.confident) source = undefined;
  }
  const status = await pageStatus(tabId);
  if (status.blocked || !status.page.injected || status.page.translated || status.page.translating) return;
  await translatePage(tabId, undefined, source);
}

api.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete") return;
  void maybeAutoTranslate(tabId, tab.url ?? null).catch(() => undefined);
});
// The moment all sites are allowed, from the popup or the options page, the page in front gets the
// look a page that just loaded gets, so the reader doesn't have to reload it to see it translated.
api.permissions.onAdded.addListener((added) => {
  if (!added.origins?.includes("<all_urls>")) return;
  void api.tabs
    .query({ active: true, lastFocusedWindow: true })
    .then(([tab]) => (tab?.id === undefined ? undefined : maybeAutoTranslate(tab.id, tab.url ?? null)))
    .catch(() => undefined);
});

// ---- context menus ----

async function installMenus(): Promise<void> {
  const settings = await loadSettings();
  api.contextMenus.removeAll(() => {
    api.contextMenus.create({
      id: MENU_TRANSLATE_PAGE,
      title: t("menuTranslatePage"),
      contexts: ["page", "frame", "link", "image"]
    });
    api.contextMenus.create({
      id: MENU_TRANSLATE_SELECTION,
      title: t("menuTranslateSelection"),
      contexts: ["selection"]
    });
    api.contextMenus.create({
      id: MENU_TRANSLATE_FIELD,
      title: t("menuTranslateField", languageName(settings.targetLanguage)),
      contexts: ["editable"]
    });
  });
}

api.runtime.onInstalled.addListener(() => {
  void installMenus();
});
api.runtime.onStartup.addListener(() => {
  void installMenus();
});
// The field entry names the language, so it has to be rebuilt when that setting changes.
api.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes["settings"]) void installMenus();
});

api.contextMenus.onClicked.addListener((info, tab) => {
  const tabId = tab?.id;
  if (tabId === undefined) return;
  if (info.menuItemId === MENU_TRANSLATE_PAGE) {
    void translatePage(tabId);
  } else if (info.menuItemId === MENU_TRANSLATE_SELECTION) {
    void handleUiRequest({ type: "glossa:translate-selection", tabId });
  } else if (info.menuItemId === MENU_TRANSLATE_FIELD) {
    void handleUiRequest({ type: "glossa:translate-field", tabId });
  }
});
