import { api } from "./api.ts";
import { englishLanguageName } from "./languages.ts";

// Every string a person reads goes through here. `chrome.i18n` picks the file under _locales that
// matches the browser's UI language and falls back to English, so a locale that is missing a key
// gets the English one rather than an empty box.
//
// A translator whose own interface is English-only is a complaint people actually file, so this
// covers the popup, the options page and what the content script puts on the page. What it does not
// cover is the engine's diagnostics: those name hosts, hashes and file sizes, and an English
// sentence around them is easier to search for than a translated one.

export function t(key: string, ...substitutions: string[]): string {
  const message = api.i18n.getMessage(key, substitutions);
  // An unknown key returns an empty string. Showing the key is more useful than showing nothing,
  // and the build refuses to ship a key that is not in the English file.
  return message || key;
}

// Language names are written in the language the interface is showing. That is the _locales folder
// chrome.i18n picked, not the browser's UI language: a Portuguese browser gets the English interface,
// so it gets English names too, rather than a menu of Portuguese names under English labels. English
// keeps the static table ("Filipino", "Bangla"), which is also the fallback for a code Intl cannot
// name. `tl` is asked for as `fil`, since Intl calls `tl` Tagalog and the catalog means Filipino.
const INTL_CODES: Record<string, string> = { tl: "fil" };
let names: { locale: string; display: Intl.DisplayNames | null } | null = null;

function displayNames(): { locale: string; display: Intl.DisplayNames | null } {
  const locale = t("languageNamesLocale");
  if (names?.locale !== locale) {
    // Anything but a plain language tag (a stubbed API in a test answers with the key) means English.
    const tag = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(locale) && locale !== "en";
    names = { locale, display: tag ? new Intl.DisplayNames([locale], { type: "language", fallback: "none" }) : null };
  }
  return names;
}

// The name as it reads inside a sentence: lowercase in Spanish and French ("de alemán a inglés").
export function languageName(code: string): string {
  const { display } = displayNames();
  if (!display) return englishLanguageName(code);
  const name = display.of(INTL_CODES[code] ?? code);
  // A browser whose ICU names `zh-Hans` and `zh-Hant` both plain "Chinese" would make two menu
  // entries read the same, so a script-tagged code that comes back as its bare language keeps the
  // English name, which says which script it is.
  const base = code.split("-")[0] ?? code;
  if (!name || (base !== code && name === display.of(base))) return englishLanguageName(code);
  return name;
}

// The name on its own, as a menu entry, chip or table cell: first letter capitalized.
export function languageLabel(code: string): string {
  const name = languageName(code);
  const first = name.codePointAt(0);
  if (first === undefined) return name;
  const letter = String.fromCodePoint(first);
  return letter.toLocaleUpperCase(displayNames().locale) + name.slice(letter.length);
}

// Fills in a document that marks its strings up:
//   <span data-i18n="popupPageLanguage"></span>
//   <input data-i18n-attr="placeholder=optionsRuleHostPlaceholder" />
// Attributes are listed as `attribute=key`, separated by commas.
export function localize(root: ParentNode = document): void {
  for (const element of root.querySelectorAll<HTMLElement>("[data-i18n]")) {
    const key = element.dataset["i18n"];
    if (key) element.textContent = t(key);
  }
  for (const element of root.querySelectorAll<HTMLElement>("[data-i18n-attr]")) {
    for (const pair of (element.dataset["i18nAttr"] ?? "").split(",")) {
      const [attribute, key] = pair.split("=").map((part) => part.trim());
      if (attribute && key) element.setAttribute(attribute, t(key));
    }
  }
}
