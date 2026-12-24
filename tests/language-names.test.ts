import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

// i18n.ts reads the extension API alias at module load, so a stub goes in first. It answers from a
// real _locales catalogue, switched per test, which is how chrome.i18n behaves for a browser whose
// interface is in that language.
type Catalogue = Record<string, { message: string }>;
async function catalogue(locale: string): Promise<Catalogue> {
  return JSON.parse(await readFile(`src/extension/_locales/${locale}/messages.json`, "utf8")) as Catalogue;
}
let messages: Catalogue = await catalogue("en");
(globalThis as { chrome?: unknown }).chrome = {
  i18n: { getMessage: (key: string) => messages[key]?.message ?? "" }
};
(globalThis as { __GLOSSA_HAS_OFFSCREEN__?: boolean }).__GLOSSA_HAS_OFFSCREEN__ = false;
const { languageLabel, languageName } = await import("../src/shared/i18n.ts");
const { englishLanguageName, knownLanguageCodes } = await import("../src/shared/languages.ts");

test("an English interface shows the static table's names", async () => {
  messages = await catalogue("en");
  for (const code of knownLanguageCodes()) {
    assert.equal(languageName(code), englishLanguageName(code), code);
    assert.equal(languageLabel(code), englishLanguageName(code), code);
  }
});

test("a German or Spanish interface names languages in its own language", async () => {
  messages = await catalogue("de");
  assert.equal(languageLabel("ja"), "Japanisch");
  assert.equal(languageName("de"), "Deutsch");
  assert.equal(languageName("tl"), "Filipino", "tl is the catalog's Filipino, not Tagalog");
  assert.equal(languageName("xx"), "xx", "a code Intl cannot name falls back to the table");
  const simplified = languageName("zh-Hans");
  const traditional = languageName("zh-Hant");
  assert.notEqual(simplified, traditional);
  assert.notEqual(simplified, languageName("zh"), "the script stays in the name");

  messages = await catalogue("es");
  assert.equal(languageName("de"), "alemán", "lowercase inside a sentence");
  assert.equal(languageLabel("de"), "Alemán", "capitalized as a menu entry");
});
