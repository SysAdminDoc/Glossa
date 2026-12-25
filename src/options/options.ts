import { api, hasOffscreenApi } from "../shared/api.ts";
import { languageLabel, languageName, localize, t } from "../shared/i18n.ts";
import { formatBytes } from "../shared/hash.ts";
import { mirrorPermissionPattern, normalizeMirrorUrl } from "../shared/catalog.ts";
import { formatGlossary, parseGlossary } from "../shared/glossary.ts";
import { knownLanguageCodes } from "../shared/languages.ts";
import type { ModelsListResponse, ProgressEvent, RouteStatus } from "../shared/messages.ts";
import { describeQuality } from "../shared/quality.ts";
import { activeEngine, ENGINE_IDLE_CHOICES, loadSettings, saveSettings, type DisplayMode, type Settings, type SiteRule } from "../shared/settings.ts";
import { sendUi } from "../shared/ui-client.ts";

const $ = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element #${id}`);
  return element as T;
};

let settings: Settings;
let models: ModelsListResponse | null = null;
let toastTimer: number | null = null;

function toast(text: string, tone: "ok" | "error" | "" = ""): void {
  const box = $("toast");
  box.textContent = text;
  box.className = `toast ${tone}`.trim();
  box.hidden = false;
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    box.hidden = true;
  }, 2600);
}

function fillLanguages(select: HTMLSelectElement, codes: string[], selected?: string): void {
  select.replaceChildren();
  const unique = Array.from(new Set(codes)).sort((a, b) => languageLabel(a).localeCompare(languageLabel(b)));
  for (const code of unique) {
    const option = document.createElement("option");
    option.value = code;
    option.textContent = languageLabel(code);
    select.append(option);
  }
  if (selected && unique.includes(selected)) select.value = selected;
}

async function persist(patch: Partial<Settings>): Promise<void> {
  settings = await saveSettings(patch);
  toast(t("optionsSaved"), "ok");
  renderPrivacy();
}

// "Page text never leaves this device" stops being true while a LibreTranslate server is the
// engine, so the privacy list says where the text goes instead.
function renderPrivacy(): void {
  const libre = activeEngine(settings, false) === "libretranslate";
  $("privacy-engine").hidden = libre;
  $("privacy-libre").hidden = !libre;
  if (libre) $("privacy-libre").textContent = t("popupPrivacyLibre", new URL(settings.libreUrl).host);
}

// The LibreTranslate server is asked for from the click, like a mirror, and saved only once it
// answers its language list: an address Glossa cannot use would fail every page with a network error.
function wireLibreServer(): void {
  const address = $<HTMLInputElement>("libre-url");
  const key = $<HTMLInputElement>("libre-key");
  address.value = settings.libreUrl;
  key.value = settings.libreApiKey;
  $("libre-save").addEventListener("click", () => {
    const url = normalizeMirrorUrl(address.value);
    if (!url) {
      toast(t("optionsLibreInvalid"), "error");
      return;
    }
    const host = new URL(url).host;
    api.permissions.request({ origins: [mirrorPermissionPattern(url)] }).then(
      async (granted) => {
        if (!granted) {
          toast(t("optionsLibreNoAccess", host), "error");
          return;
        }
        let count: number;
        try {
          const response = await fetch(`${url}languages`, { credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(10_000) });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const languages: unknown = await response.json();
          if (!Array.isArray(languages)) throw new Error(t("optionsLibreNotServer"));
          count = languages.length;
        } catch (error) {
          toast(t("optionsLibreFailed", host, error instanceof Error ? error.message : String(error)), "error");
          return;
        }
        settings = await saveSettings({ engine: "libretranslate", libreUrl: url, libreApiKey: key.value });
        renderPrivacy();
        address.value = url;
        toast(t("optionsLibreConnected", host, String(count)), "ok");
        await refreshModels();
      },
      () => toast(t("optionsLibreNoAccess", host), "error")
    );
  });
}

function renderModes(): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>(".segmented button")) {
    button.classList.toggle("active", button.dataset["mode"] === settings.displayMode);
  }
}

function renderNever(): void {
  const chips = $("never-chips");
  chips.replaceChildren();
  for (const code of settings.neverTranslateLanguages) {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = languageLabel(code);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", t("optionsRemoveLanguage", languageName(code)));
    remove.addEventListener("click", () => {
      void persist({ neverTranslateLanguages: settings.neverTranslateLanguages.filter((c) => c !== code) }).then(renderNever);
    });
    chip.append(remove);
    chips.append(chip);
  }
}

// Translating by language means telling the language of every page that loads, so it needs access
// to all sites, and like a rule's permission that can be declined at the prompt or taken back later
// from the browser's own extension page. The panel is the only place that can say so.
const ALL_SITES = { origins: ["<all_urls>"] };

async function allSitesAllowed(): Promise<boolean> {
  try {
    return await api.permissions.contains(ALL_SITES);
  } catch {
    return false;
  }
}

// Has to be called from the click itself: the browser only shows the prompt for a user gesture, and
// an await before it would spend the gesture.
function requestAllSites(): Promise<boolean> {
  return api.permissions.request(ALL_SITES).then(
    (granted) => granted,
    () => false
  );
}

function renderAlways(): void {
  const chips = $("always-chips");
  chips.replaceChildren();
  for (const code of settings.alwaysTranslateLanguages) {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = languageLabel(code);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", t("optionsRemoveLanguage", languageName(code)));
    remove.addEventListener("click", () => {
      void persist({ alwaysTranslateLanguages: settings.alwaysTranslateLanguages.filter((c) => c !== code) }).then(renderAlways);
    });
    chip.append(remove);
    chips.append(chip);
  }
  $<HTMLInputElement>("auto-translate").checked = settings.autoTranslate;
  const waiting = $("always-waiting");
  const wanted = (): boolean => settings.autoTranslate || settings.alwaysTranslateLanguages.length > 0;
  waiting.hidden = true;
  if (!wanted()) return;
  void allSitesAllowed().then((allowed) => {
    waiting.hidden = allowed || !wanted();
  });
}

// An "always" rule needs access to that site or it does nothing at all, and the permission can be
// declined at the prompt or taken back later from the browser's own extension page. The table is
// the only place that can say so.
async function ruleIsArmed(host: string, rule: SiteRule): Promise<boolean> {
  if (rule !== "always") return true;
  try {
    return await api.permissions.contains({ origins: [`*://${host}/*`] });
  } catch {
    return false;
  }
}

function renderRules(): void {
  const body = $<HTMLTableElement>("rules").tBodies[0]!;
  body.replaceChildren();
  const hosts = Object.keys(settings.siteRules).sort();
  if (hosts.length === 0) {
    const row = body.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 3;
    cell.className = "empty";
    cell.textContent = t("optionsRulesEmpty");
    return;
  }
  for (const host of hosts) {
    const row = body.insertRow();
    row.insertCell().textContent = host;
    const rule = settings.siteRules[host]!;
    const state = row.insertCell();
    state.textContent = t(rule === "always" ? "optionsRuleAlwaysLong" : "optionsRuleNeverLong");
    void ruleIsArmed(host, rule).then((armed) => {
      if (armed) return;
      state.textContent = t("optionsRuleWaiting");
      state.title = t("optionsRuleWaitingTitle", host);
      state.className = "warn";
    });
    const actions = row.insertCell();
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn small danger";
    remove.textContent = t("optionsRemove");
    remove.addEventListener("click", () => {
      const next = { ...settings.siteRules };
      delete next[host];
      void persist({ siteRules: next }).then(renderRules);
    });
    actions.append(remove);
  }
}

function renderModels(): void {
  const body = $<HTMLTableElement>("models").tBodies[0]!;
  body.replaceChildren();
  const status = $("catalog-status");
  // Mozilla's two sources, and the button that retries the CDN, mean nothing while a mirror serves.
  $("source-hint").hidden = Boolean(settings.mirrorUrl);
  if (!models) {
    status.textContent = t("optionsCatalogLoading");
    return;
  }
  if (models.catalogFetchedAt) {
    const age = Math.max(0, Date.now() - models.catalogFetchedAt);
    const hours = Math.round(age / 3_600_000);
    const source =
      models.byteSource === "mirror" && settings.mirrorUrl
        ? t("optionsSourceMirrorName", new URL(settings.mirrorUrl).host)
        : t(models.byteSource === "mozilla-gcs" ? "optionsSourceBucketName" : "optionsSourceCdnName");
    status.textContent = t(
      "optionsCatalogLine",
      String(models.sources.length),
      String(models.targets.length),
      hours < 1 ? t("optionsCatalogJustNow") : t("optionsCatalogHoursAgo", String(hours)),
      source
    );
  } else {
    status.textContent = models.catalogError
      ? t("optionsCatalogUnavailableLine", models.catalogError)
      : t("optionsCatalogNotFetched");
  }
  if (models.installed.length === 0) {
    const row = body.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 4;
    cell.className = "empty";
    cell.textContent = t("optionsModelsEmptyLine");
  }
  for (const pair of models.installed.sort((a, b) => a.pairKey.localeCompare(b.pairKey))) {
    const row = body.insertRow();
    row.insertCell().textContent = `${languageLabel(pair.sourceLanguage)} → ${languageLabel(pair.targetLanguage)}`;
    row.insertCell().textContent = pair.version;
    row.insertCell().textContent = formatBytes(pair.bytes);
    const actions = row.insertCell();
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn small danger";
    remove.textContent = t("optionsDeleteModel");
    remove.addEventListener("click", async () => {
      remove.disabled = true;
      await sendUi({ type: "glossa:models:delete", pairKey: pair.pairKey });
      toast(t("optionsDeleted", pair.pairKey), "ok");
      await refreshModels();
    });
    actions.append(remove);
  }
  const codes = models.targets.length > 0 ? Array.from(new Set([...models.sources, ...models.targets])) : knownLanguageCodes();
  const from = $<HTMLSelectElement>("install-from");
  const to = $<HTMLSelectElement>("install-to");
  const previousFrom = from.value;
  const previousTo = to.value;
  fillLanguages(from, codes, previousFrom || undefined);
  fillLanguages(to, codes, previousTo || settings.targetLanguage);
}

async function refreshModels(): Promise<void> {
  try {
    models = await sendUi<ModelsListResponse>({ type: "glossa:models:list" });
  } catch (error) {
    models = { installed: [], sources: [], targets: [], catalogFetchedAt: null, catalogError: String(error), engineLoaded: false, engineSupported: true, byteSource: "mozilla-cdn" };
  }
  renderModels();
}

function showProgress(fraction: number | null, text: string): void {
  const box = $("progress");
  const fill = $("progress-fill");
  box.hidden = false;
  const bar = $("progress-bar");
  if (fraction === null) {
    fill.classList.add("indeterminate");
    fill.style.width = "";
    bar.removeAttribute("aria-valuenow");
  } else {
    const percent = Math.round(Math.max(0, Math.min(1, fraction)) * 100);
    fill.classList.remove("indeterminate");
    fill.style.width = `${percent}%`;
    bar.setAttribute("aria-valuenow", String(percent));
  }
  $("progress-text").textContent = text;
}

function hideProgress(): void {
  $("progress").hidden = true;
}

api.runtime.onMessage.addListener((message: unknown) => {
  const event = message as ProgressEvent;
  if (!event || event.type !== "glossa:progress") return;
  if (event.phase === "download") {
    showProgress(
      event.totalBytes ? event.loadedBytes / event.totalBytes : null,
      t("popupDownloading", event.pairKey, formatBytes(event.loadedBytes), formatBytes(event.totalBytes))
    );
  } else if (event.phase === "store") {
    showProgress(null, t("popupVerifying", event.file ?? event.pairKey));
  } else if (event.phase === "load") {
    showProgress(null, t("popupLoadingEngine", event.pairKey));
  } else if (event.phase === "done") {
    hideProgress();
    void refreshModels();
  } else if (event.phase === "error") {
    hideProgress();
    toast(event.error ?? t("popupDownloadFailed"), "error");
  }
});

async function init(): Promise<void> {
  localize();
  $("version").textContent = `v${api.runtime.getManifest().version}`;
  settings = await loadSettings();

  // The language translated into is never one to translate from, so it is not offered there.
  const alwaysAdd = $<HTMLSelectElement>("always-add");
  const fillAlways = (): void => {
    fillLanguages(alwaysAdd, knownLanguageCodes().filter((code) => code !== settings.targetLanguage), alwaysAdd.value);
  };

  const target = $<HTMLSelectElement>("target");
  fillLanguages(target, knownLanguageCodes(), settings.targetLanguage);
  target.addEventListener("change", () => void persist({ targetLanguage: target.value }).then(fillAlways));

  // Chrome's own translator is offered only where this page can see it (Chrome 138 or later, on a
  // desktop), so Firefox never lists it. Someone who picked it keeps a way back, even if the
  // browser has since lost the API. A LibreTranslate server is offered everywhere, and becomes the
  // engine only once its address is saved and answers.
  const engine = $<HTMLSelectElement>("engine");
  const libreFields = $("libre-fields");
  const chromeOffered = typeof self.Translator?.create === "function" || settings.engine === "chrome";
  $<HTMLOptionElement>("engine-chrome").hidden = !chromeOffered;
  $("engine-chrome-hint").hidden = !chromeOffered;
  engine.value = settings.engine === "libretranslate" && !settings.libreUrl ? "bergamot" : settings.engine;
  libreFields.hidden = engine.value !== "libretranslate";
  engine.addEventListener("change", () => {
    libreFields.hidden = engine.value !== "libretranslate";
    if (engine.value === "libretranslate" && !settings.libreUrl) return;
    const choice = engine.value === "chrome" || engine.value === "libretranslate" ? engine.value : "bergamot";
    void persist({ engine: choice }).then(refreshModels);
  });
  wireLibreServer();
  renderPrivacy();

  for (const button of document.querySelectorAll<HTMLButtonElement>(".segmented button")) {
    button.addEventListener("click", () => {
      void persist({ displayMode: button.dataset["mode"] as DisplayMode }).then(renderModes);
    });
  }
  renderModes();

  const hover = $<HTMLInputElement>("hover");
  hover.checked = settings.showOriginalOnHover;
  hover.addEventListener("change", () => void persist({ showOriginalOnHover: hover.checked }));

  const skipFields = $<HTMLInputElement>("skip-form-fields");
  skipFields.checked = settings.skipFormFields;
  skipFields.addEventListener("change", () => void persist({ skipFormFields: skipFields.checked }));
  const mainFirst = $<HTMLInputElement>("main-first");
  mainFirst.checked = settings.mainContentFirst;
  mainFirst.addEventListener("change", () => void persist({ mainContentFirst: mainFirst.checked }));

  const selectionPopup = $<HTMLInputElement>("selection-popup");
  selectionPopup.checked = settings.selectionPopup;
  selectionPopup.addEventListener("change", () => void persist({ selectionPopup: selectionPopup.checked }));

  const neverAdd = $<HTMLSelectElement>("never-add");
  fillLanguages(neverAdd, knownLanguageCodes());
  $("never-add-btn").addEventListener("click", () => {
    const code = neverAdd.value;
    if (!code || settings.neverTranslateLanguages.includes(code)) return;
    // A language is read or it is translated, so adding it to one list takes it off the other.
    void persist({
      neverTranslateLanguages: [...settings.neverTranslateLanguages, code],
      alwaysTranslateLanguages: settings.alwaysTranslateLanguages.filter((c) => c !== code)
    }).then(() => {
      renderNever();
      renderAlways();
    });
  });
  renderNever();

  fillAlways();
  const armAlways = (asked: Promise<boolean>): void => {
    void asked.then((granted) => {
      renderAlways();
      if (!granted) toast(t("optionsAlwaysNoAccessToast"), "error");
    });
  };
  $("always-add-btn").addEventListener("click", () => {
    const code = alwaysAdd.value;
    if (!code || settings.alwaysTranslateLanguages.includes(code)) return;
    // Asked before the save, while this click still counts as the user's gesture. A refusal leaves
    // the language on the list, inert, with the line under it saying why.
    const asked = requestAllSites();
    void persist({
      alwaysTranslateLanguages: [...settings.alwaysTranslateLanguages, code],
      neverTranslateLanguages: settings.neverTranslateLanguages.filter((c) => c !== code)
    }).then(() => {
      renderNever();
      renderAlways();
      armAlways(asked);
    });
  });
  $("always-allow").addEventListener("click", () => armAlways(requestAllSites()));
  $<HTMLInputElement>("auto-translate").addEventListener("change", (event) => {
    const on = (event.target as HTMLInputElement).checked;
    // Asked before the save, while the click still counts as the user's gesture.
    const asked = on ? requestAllSites() : null;
    void persist({ autoTranslate: on }).then(() => {
      renderAlways();
      if (asked) armAlways(asked);
    });
  });
  renderAlways();

  // The browser words the durations, in the interface language and with its own plurals. Firefox
  // runs the engine in an event page it suspends about 30 seconds after the last event, whatever
  // this says, so the choice is Chrome's alone.
  $("engine-idle-field").hidden = !hasOffscreenApi;
  $("engine-idle-hint").hidden = !hasOffscreenApi;
  const idle = $<HTMLSelectElement>("engine-idle");
  for (const seconds of ENGINE_IDLE_CHOICES) {
    const option = document.createElement("option");
    option.value = String(seconds);
    const [amount, unit] = seconds < 60 ? [seconds, "second"] : [seconds / 60, "minute"];
    option.textContent = new Intl.NumberFormat(api.i18n.getUILanguage(), { style: "unit", unit, unitDisplay: "long" }).format(amount);
    idle.append(option);
  }
  idle.value = String(settings.engineIdleSeconds);
  idle.addEventListener("change", () => void persist({ engineIdleSeconds: Number(idle.value) }));

  // Saved when the box loses focus, then shown back as stored: a line that could not be a term is
  // dropped, and a term given twice keeps its last line.
  const glossary = $<HTMLTextAreaElement>("glossary");
  glossary.value = formatGlossary(settings.glossary);
  glossary.addEventListener("change", () => {
    void persist({ glossary: parseGlossary(glossary.value) }).then(() => {
      glossary.value = formatGlossary(settings.glossary);
    });
  });

  // What the browser will call this host when a page from it is open: punycode for a non-ASCII name,
  // no port, no path. A rule stored under anything else can never match and looks active forever.
  function normalizeHost(value: string): string {
    const raw = value.trim().replace(/^[a-z]+:\/\//i, "").replace(/\/.*$/, "");
    if (!raw) return "";
    try {
      return new URL(`https://${raw}`).hostname;
    } catch {
      return raw.toLowerCase().replace(/:\d+$/, "");
    }
  }

  $("rule-add").addEventListener("click", () => {
    const input = $<HTMLInputElement>("rule-host");
    const host = normalizeHost(input.value);
    if (!host) {
      toast(t("optionsEnterHost"), "error");
      return;
    }
    const kind = $<HTMLSelectElement>("rule-kind").value as SiteRule;
    // "Always" means Glossa reads that site on its own, which needs a host permission for it. The
    // request has to be made from this click, and a refusal leaves the rule in place but inert.
    if (kind === "always") {
      api.permissions.request({ origins: [`*://${host}/*`] }).then(
        (granted) => {
          if (!granted) {
            toast(t("optionsNoAccessToast", host), "error");
          }
        },
        () => toast(t("optionsBadHostToast", host), "error")
      );
    }
    void persist({ siteRules: { ...settings.siteRules, [host]: kind } }).then(() => {
      input.value = "";
      renderRules();
    });
  });
  renderRules();

  const experimental = $<HTMLInputElement>("experimental-models");
  experimental.checked = settings.experimentalModels;
  experimental.addEventListener("change", async () => {
    await persist({ experimentalModels: experimental.checked });
    // The language lists and every route depend on which records the catalog gate lets through.
    await refreshModels();
  });

  // A mirror is the user's own server. Its host is asked for from this click, because both browsers
  // refuse a permission request anywhere else, and only a granted one is saved: a mirror Glossa may
  // not reach would turn every download into a bare network error.
  const mirror = $<HTMLInputElement>("mirror");
  mirror.value = settings.mirrorUrl;
  $("mirror-save").addEventListener("click", () => {
    const url = normalizeMirrorUrl(mirror.value);
    if (!url) {
      toast(t("optionsMirrorInvalid"), "error");
      return;
    }
    const host = new URL(url).host;
    api.permissions.request({ origins: [mirrorPermissionPattern(url)] }).then(
      async (granted) => {
        if (!granted) {
          toast(t("optionsMirrorNoAccess", host), "error");
          return;
        }
        settings = await saveSettings({ mirrorUrl: url });
        mirror.value = url;
        toast(t("optionsMirrorSaved", host), "ok");
        await refreshModels();
      },
      () => toast(t("optionsMirrorNoAccess", host), "error")
    );
  });
  $("mirror-clear").addEventListener("click", async () => {
    settings = await saveSettings({ mirrorUrl: "" });
    mirror.value = "";
    toast(t("optionsMirrorCleared"), "ok");
    await refreshModels();
  });

  $("catalog-refresh").addEventListener("click", async () => {
    const button = $<HTMLButtonElement>("catalog-refresh");
    button.disabled = true;
    try {
      const result = await sendUi<{ fetchedAt: number | null; error: string | null }>({ type: "glossa:catalog:refresh" });
      toast(result.error ? t("optionsCatalogRefreshFailed", result.error) : t("optionsCatalogRefreshed"), result.error ? "error" : "ok");
    } finally {
      button.disabled = false;
      await refreshModels();
    }
  });

  // What is being downloaded right now, so the button can stop it.
  let downloading: string | null = null;

  $("cancel-download").addEventListener("click", async () => {
    if (!downloading) return;
    await sendUi({ type: "glossa:models:cancel", pairKey: downloading }).catch(() => undefined);
    toast(t("optionsDownloadCancelled"));
  });

  $("reset-source").addEventListener("click", async () => {
    const result = await sendUi<{ byteSource: string }>({ type: "glossa:models:reset-source" });
    toast(t(result.byteSource === "mozilla-cdn" ? "optionsSourceCdn" : "optionsSourceBucket"), "ok");
    await refreshModels();
  });

  // The pair picked for download, and how its model compares with an online translator. Asked
  // when the reader picks a pair, never on opening the page: looking at the settings is no reason
  // to fetch anything from Mozilla.
  const installFrom = $<HTMLSelectElement>("install-from");
  const installTo = $<HTMLSelectElement>("install-to");
  const showInstallQuality = async (): Promise<void> => {
    const box = $("install-quality");
    const from = installFrom.value;
    const to = installTo.value;
    let hops: RouteStatus["quality"];
    if (from && to && from !== to) {
      const status = await sendUi<RouteStatus>({ type: "glossa:route-status", sourceLanguage: from, targetLanguage: to }).catch(() => null);
      // Asked again while this one was out: the answer belongs to another pair.
      if (installFrom.value !== from || installTo.value !== to) return;
      hops = status && !status.installed ? status.quality : undefined;
    }
    box.hidden = !hops;
    if (!hops) return;
    const { label, detail, lower } = describeQuality(hops);
    box.textContent = label;
    box.title = detail;
    box.classList.toggle("lower", lower);
  };
  installFrom.addEventListener("change", () => void showInstallQuality());
  installTo.addEventListener("change", () => void showInstallQuality());

  $("install").addEventListener("click", async () => {
    const from = $<HTMLSelectElement>("install-from").value;
    const to = $<HTMLSelectElement>("install-to").value;
    if (!from || !to || from === to) {
      toast(t("optionsPickTwo"), "error");
      return;
    }
    const button = $<HTMLButtonElement>("install");
    button.disabled = true;
    downloading = `${from}->${to}`;
    showProgress(0, t("popupStartingDownload"));
    try {
      await sendUi({ type: "glossa:models:install", sourceLanguage: from, targetLanguage: to });
      toast(t("optionsPairReady", languageName(from), languageName(to)), "ok");
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    } finally {
      button.disabled = false;
      downloading = null;
      hideProgress();
      await refreshModels();
      await showInstallQuality();
    }
  });

  await refreshModels();
}

void init();
