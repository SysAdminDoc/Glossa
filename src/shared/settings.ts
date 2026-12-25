import { api } from "./api.ts";
import { t } from "./i18n.ts";
import { normalizeMirrorUrl } from "./catalog.ts";
import { sanitizeGlossary, type GlossaryEntry } from "./glossary.ts";

export type DisplayMode = "bilingual" | "replace";
export type SiteRule = "always" | "never";
// Bergamot is bundled and works everywhere. Chrome's built-in Translator is Chrome 138+ on desktop
// only, with packs from Google's component updater, so it is never the default. A LibreTranslate
// server sends page text to a host the user names, so it is only ever picked by hand.
export type EngineChoice = "bergamot" | "chrome" | "libretranslate";

export interface Settings {
  schemaVersion: 1;
  // Language to translate into. Defaults to the browser UI language at first run.
  targetLanguage: string;
  displayMode: DisplayMode;
  // Show the original text as a tooltip when hovering a translated block in replace mode.
  showOriginalOnHover: boolean;
  // Selection popup is opt-in. Popups on every selection are a known irritant.
  selectionPopup: boolean;
  // Per-host rules. "always" needs the optional all-sites permission to fire automatically.
  siteRules: Record<string, SiteRule>;
  // Languages the user reads fluently. Pages in these languages are never offered for translation.
  neverTranslateLanguages: string[];
  // Languages whose pages translate themselves as they load, on any site (#3). Like an "always"
  // rule, it needs the optional all-sites permission to fire, and a "never" rule for a site wins.
  alwaysTranslateLanguages: string[];
  // Every page surely in a language the user doesn't read translates itself as it loads, with no
  // button pressed. On by default, but it fires only once the user has allowed all sites: telling a
  // page's language means reading it, and the browser asks for that with one click.
  autoTranslate: boolean;
  // Never translate inside form fields, even when a rule matches.
  skipFormFields: boolean;
  // Translate the page's article before its menus and sidebars. Only the order changes.
  mainContentFirst: boolean;
  // Refresh the model catalog at most this often. The catalog is the only periodic network call.
  catalogRefreshHours: number;
  // A source language the user picked by hand for a host, remembered so they do not pick it again
  // on every visit. Detection is a guess; this is not.
  sourceLanguages: Record<string, string>;
  // Offer the catalog's prerelease models (Azerbaijani, Belarusian, Bosnian, Norwegian, Nynorsk).
  // Mozilla gates them to its nightly channel, so they are off by default here too.
  experimentalModels: boolean;
  engine: EngineChoice;
  // A model mirror the user runs, as a normalised base address ending in "/", or "" for Mozilla's
  // hosts. With one set, the catalog and every model file come from there and nowhere else.
  mirrorUrl: string;
  // The user's LibreTranslate server, normalised like a mirror (https, or http on this computer),
  // or "". Its API key, when the server asks for one.
  libreUrl: string;
  libreApiKey: string;
  // Terms the user never wants translated, or always wants translated their own way.
  glossary: GlossaryEntry[];
  // How long the engine keeps its models loaded after the last request, in seconds. Longer saves
  // reloading tens of megabytes between pages; shorter gives the memory back sooner.
  engineIdleSeconds: number;
}

export const ENGINE_IDLE_CHOICES = [15, 60, 300, 900];

export const SETTINGS_KEY = "settings";

export function defaultSettings(uiLanguage?: string): Settings {
  const target = normalizeUiLanguage(uiLanguage) ?? "en";
  return {
    schemaVersion: 1,
    targetLanguage: target,
    displayMode: "bilingual",
    showOriginalOnHover: true,
    selectionPopup: false,
    siteRules: {},
    neverTranslateLanguages: [target],
    alwaysTranslateLanguages: [],
    autoTranslate: true,
    skipFormFields: true,
    mainContentFirst: true,
    catalogRefreshHours: 24,
    sourceLanguages: {},
    experimentalModels: false,
    engine: "bergamot",
    mirrorUrl: "",
    libreUrl: "",
    libreApiKey: "",
    glossary: [],
    engineIdleSeconds: 15
  };
}

function normalizeUiLanguage(tag: string | undefined): string | null {
  if (!tag) return null;
  const lower = tag.toLowerCase();
  if (lower.startsWith("zh")) {
    return /hant|tw|hk|mo/.test(lower) ? "zh-Hant" : "zh-Hans";
  }
  const primary = lower.split(/[-_]/)[0];
  return primary && primary.length >= 2 ? primary : null;
}

// Merge stored values over defaults so a newly added key always has a value and a corrupt
// stored blob never takes the extension down.
export function mergeSettings(stored: unknown, uiLanguage?: string): Settings {
  const base = defaultSettings(uiLanguage);
  if (!stored || typeof stored !== "object") return base;
  const input = stored as Partial<Record<keyof Settings, unknown>>;
  const out: Settings = { ...base };
  if (typeof input.targetLanguage === "string" && input.targetLanguage) {
    out.targetLanguage = input.targetLanguage;
  }
  if (input.displayMode === "bilingual" || input.displayMode === "replace") {
    out.displayMode = input.displayMode;
  }
  if (typeof input.showOriginalOnHover === "boolean") out.showOriginalOnHover = input.showOriginalOnHover;
  if (typeof input.selectionPopup === "boolean") out.selectionPopup = input.selectionPopup;
  if (typeof input.autoTranslate === "boolean") out.autoTranslate = input.autoTranslate;
  if (typeof input.skipFormFields === "boolean") out.skipFormFields = input.skipFormFields;
  if (typeof input.mainContentFirst === "boolean") out.mainContentFirst = input.mainContentFirst;
  if (typeof input.experimentalModels === "boolean") out.experimentalModels = input.experimentalModels;
  if (input.engine === "bergamot" || input.engine === "chrome" || input.engine === "libretranslate") out.engine = input.engine;
  // Whatever is stored goes through the same check as what is typed: an imported settings blob
  // with a plain-http or credential-bearing address gets Mozilla's hosts, not that address.
  if (typeof input.mirrorUrl === "string") out.mirrorUrl = normalizeMirrorUrl(input.mirrorUrl) ?? "";
  if (typeof input.libreUrl === "string") out.libreUrl = normalizeMirrorUrl(input.libreUrl) ?? "";
  if (typeof input.libreApiKey === "string") out.libreApiKey = input.libreApiKey.trim().slice(0, 256);
  out.glossary = sanitizeGlossary(input.glossary);
  if (typeof input.engineIdleSeconds === "number" && ENGINE_IDLE_CHOICES.includes(input.engineIdleSeconds)) {
    out.engineIdleSeconds = input.engineIdleSeconds;
  }
  if (typeof input.catalogRefreshHours === "number" && input.catalogRefreshHours >= 1) {
    out.catalogRefreshHours = Math.min(input.catalogRefreshHours, 24 * 30);
  }
  if (Array.isArray(input.neverTranslateLanguages)) {
    out.neverTranslateLanguages = input.neverTranslateLanguages.filter(
      (value): value is string => typeof value === "string" && value.length > 0
    );
  }
  if (Array.isArray(input.alwaysTranslateLanguages)) {
    const codes = input.alwaysTranslateLanguages.filter((value): value is string => typeof value === "string" && value.length > 0);
    out.alwaysTranslateLanguages = [...new Set(codes)];
  }
  if (input.sourceLanguages && typeof input.sourceLanguages === "object") {
    const chosen: Record<string, string> = {};
    for (const [host, code] of Object.entries(input.sourceLanguages as Record<string, unknown>)) {
      if (host && typeof code === "string" && code) chosen[host] = code;
    }
    out.sourceLanguages = chosen;
  }
  if (input.siteRules && typeof input.siteRules === "object") {
    const rules: Record<string, SiteRule> = {};
    for (const [host, rule] of Object.entries(input.siteRules as Record<string, unknown>)) {
      if ((rule === "always" || rule === "never") && host) rules[host] = rule;
    }
    out.siteRules = rules;
  }
  return out;
}

// The engine that actually runs. Chrome's only where the browser has it (Firefox never does,
// whatever an imported settings blob says), a LibreTranslate server only once one is set.
export function activeEngine(settings: Pick<Settings, "engine" | "libreUrl">, chromeAvailable: boolean): EngineChoice {
  if (settings.engine === "chrome" && chromeAvailable) return "chrome";
  if (settings.engine === "libretranslate" && settings.libreUrl) return "libretranslate";
  return "bergamot";
}

// The catalog is the only periodic network call Glossa makes, so the interval is a setting rather
// than a constant.
export function catalogMaxAgeMs(settings: Pick<Settings, "catalogRefreshHours">): number {
  const hours = Number.isFinite(settings.catalogRefreshHours) ? settings.catalogRefreshHours : 24;
  return Math.max(1, Math.min(hours, 24 * 30)) * 60 * 60 * 1000;
}

// Whether the user's settings allow translating this page at all. Returns the reason not to, or
// null when nothing is in the way.
export function blockedReason(
  settings: Pick<Settings, "siteRules" | "neverTranslateLanguages">,
  url: string | null,
  detectedLanguage: string | null,
  languageName: (code: string) => string
): string | null {
  const host = hostOf(url);
  if (host && settings.siteRules[host] === "never") {
    return t("blockedBySiteRule", host);
  }
  if (detectedLanguage && settings.neverTranslateLanguages.includes(detectedLanguage)) {
    return t("blockedByKnownLanguage", languageName(detectedLanguage));
  }
  return null;
}

// Why a page that just loaded should be looked at for translating by itself, or null when it should
// not. A rule for the site says more than a rule for a language, in both directions: "always" needs
// no detection at all, and "never" keeps the page as it is whatever it is written in.
export function autoTranslateTrigger(
  settings: Pick<Settings, "siteRules" | "alwaysTranslateLanguages" | "autoTranslate">,
  url: string | null | undefined
): "site" | "language" | null {
  const host = hostOf(url);
  if (!host) return null;
  const rule = settings.siteRules[host];
  if (rule === "never") return null;
  if (rule === "always") return "site";
  return settings.autoTranslate || settings.alwaysTranslateLanguages.length > 0 ? "language" : null;
}

// Whether a page in this language translates itself because every page in a language the user
// doesn't read does. The same sure detection as below, and the same languages left alone.
export function translatesEveryPage(
  settings: Pick<Settings, "autoTranslate" | "neverTranslateLanguages" | "targetLanguage">,
  language: string | null | undefined,
  confident: boolean
): boolean {
  if (!settings.autoTranslate || !language || !confident) return false;
  return language !== settings.targetLanguage && !settings.neverTranslateLanguages.includes(language);
}

// Whether a page in this language translates itself. The language has to be sure: this runs with
// nobody looking at a popup that could correct a guess, and a page translated from the wrong
// language is worse than one left alone. A language the user reads is left alone even when it is
// on both lists, and so is the language being translated into.
export function isAlwaysTranslated(
  settings: Pick<Settings, "alwaysTranslateLanguages" | "neverTranslateLanguages" | "targetLanguage">,
  language: string | null | undefined,
  confident: boolean
): boolean {
  if (!language || !confident) return false;
  if (language === settings.targetLanguage || settings.neverTranslateLanguages.includes(language)) return false;
  return settings.alwaysTranslateLanguages.includes(language);
}

export function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

export async function loadSettings(): Promise<Settings> {
  const stored = await api.storage.local.get(SETTINGS_KEY);
  return mergeSettings(stored[SETTINGS_KEY], api.i18n.getUILanguage());
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const current = await loadSettings();
  const next = mergeSettings({ ...current, ...patch }, api.i18n.getUILanguage());
  await api.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}
