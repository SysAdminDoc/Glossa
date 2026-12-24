# Research — Glossa
Date: 2026-12-24 — replaces all prior research.

## Executive Summary

Glossa is at v0.4.0 (released 2026-12-07, HEAD `6eef4b7`, nothing committed since). It's a Chrome 116+ and Firefox 142+ MV3 extension that translates pages on the device with Mozilla's Bergamot engine and Mozilla's models, and it can also use Chrome's own Translator API. Its strongest shape is still the combination nobody else ships: no cloud path at all, hash-checked Mozilla models, bilingual display, and 59 catalog languages. The tracker holds one open issue (#5, Wikipedia citations) and one open PR (#4, test-only dependency refresh), both from the same contributor.

Two weak spots came out of this pass.

The first is the engine. The Bergamot build Glossa pins (`vendor/bergamot/engine.lock.json`, wasm sha256 `f38ef807…`) is the exact binary in an open upstream report, mozilla/translations#1488. A model built after earlier translations in the same WebAssembly instance inherits a leftover value for an option that was never set. Then it either crashes with "memory access out of bounds" or quietly cuts sentences every 15 or so tokens. Glossa's worker builds models lazily into a running instance, so a reader who translates a second language pair in one session can get the broken model. When the crash does happen, nothing restarts the instance.

The second is the inline-markup layer, where ordinary pages leak words, digits or layout:
- Citation and footnote markers reach the engine as translatable markup (#5).
- HTML comments are sent along with the unit.
- IBANs and phone numbers are held only in fragments.
- Engine HTML is filtered by a denylist before it's imported.

The field has moved too. Immersive Translate (2026-11-13) and kiss-translator (2026-12-13) now offer on-device translation, and Edge's built-in on-device page translation is due in February 2027. Linguist, the closest Bergamot-based rival, made Google its default engine and added telemetry in v7.1.0. "On-device" alone no longer sets Glossa apart. What does is no cloud path, Mozilla's full model range and getting real pages right.

Top opportunities, in order:
1. Hold citation and footnote markers whole, once, with no added space (G-60). Fixes #5 and the same defect across MediaWiki articles.
2. Build every model on a fresh engine instance until Mozilla ships a fixed engine (G-70). Removes the silent quality loss and the crash from #1488.
3. Treat a WebAssembly trap as a dead engine, restart and retry once (G-71).
4. Filter engine HTML with an allowlist of the unit's own markup (G-61). The Translator API draft says model output is untrusted markup.
5. Hold whole IBANs, card numbers and international phone numbers (G-62). Firefox has an open report of an altered IBAN in webmail.
6. Strip HTML comments before the engine sees them (G-64).
7. Names and right-to-left direction for Filipino and Uyghur (G-63).
8. Land PR #4. It closes G-58 and the `ws` advisory published 2026-12-01.
9. Tell the reader when a page opts out of translation as a whole, instead of reporting it translated (G-72).
10. A Chrome Web Store and Edge Add-ons listing (G-73). This one waits on the owner's yes.

## Product Map

- **Core workflows:**
  - Translate the tab, bilingual (a `glossa-translation` block under each unit) or replace (page elements reused by `data-glossa-id`).
  - Show the original without a reload.
  - Translate a selection, or a text field from the context menu.
  - Always-translate and never-translate languages, plus per-site rules.
  - Glossary.
  - Model manager with a mirror setting.
  - Optional Chrome Translator engine, hosted in the offscreen document.
  - UI in de, en, es, fr, ja and zh_CN.
- **Personas:**
  - Privacy-minded readers who refuse cloud translators.
  - Learners who keep the original in view.
  - Users of Brave, Firefox or Edge, where the Google path is blocked or unwanted. Brave's own translator is a cloud service (Lingvanex, proxied), and Brave lets an enabled translation extension take over from it.
  - Technical readers. The #5 reporter is one, and PR #2 and PR #4 came from contributors.
- **Platforms:**
  - Chromium 116+ (Chrome, Edge, Brave). Issue #5 confirms Bergamot runs on Brave for macOS.
  - Firefox 142+ (`strict_min_version`, with `data_collection_permissions`).
  - Firefox for Android is still open as G-17.
- **Data flow:**
  - Content script, then background, then engine worker.
  - Catalog: `translations-models-v2`, 404 records over 59 languages, last changed 2026-10-06 (the Albanian, Belarusian, Azerbaijani, Filipino and Uyghur additions).
  - Engine: `translations-wasm-v2` 4.0, bergamot-translator v0.6.0. The record is unchanged since 2025-10-14.
  - Chromium fetches model bytes from the GCS registry, joined to the catalog by model hash.
  - A newer catalog version of an installed pair changes its record ids, so `isPairInstalled` in `src/engine/model-store.ts` reports it as not installed and the next download replaces the old files.
  - Nothing else goes over the network.
- **Adoption (release asset downloads, 2026-12-24):**
  - v0.4.0: Chrome zip 19, CRX 9, Firefox 5.
  - v0.3.0: 37, 33, 22.
  - The README says "Glossa is not in any store yet", and Chromium refuses a self-signed CRX downloaded from the web.

## Competitive Landscape

- **Firefox Translations (reference, MPL-2.0).**
  - Firefox 158 added Albanian, Belarusian and Filipino. Firefox 160 (2026-11-10) changed nothing in translations.
  - The trialML WebExtensions API (Firefox's ML inference API for extensions) is being removed: Bugzilla 2030520, patches attached 2026-12-02, fixed for 164. Extensions get no route into Firefox's engine.
  - Its merge code admits two of the defects #5 shows. `translations-document.sys.mjs` says "The Translations Engine can sometimes duplicate HTML" and that elements get "duplicated by translation but then not given text content. This happens on Wikipedia articles".
  - Its excluded tags don't include `SUP` or `CITE`.
  - Open reports Glossa can get ahead of: comments in inline tags break alignment (Bugzilla 1908933), pages with several source languages (1952764), an IBAN, BIC and beneficiary name altered in webmail (2104219, filed 2026-12-10), a linked word repeated through a pivot (1844096).
- **mozilla/translations (upstream engine and models).**
  - #1488 (open): the engine defect described in the summary. Details under Reported Issues.
  - #1489 (moved from Bugzilla 2094646 on 2026-11-18): the ro→en model invents words for Google Maps icon glyphs.
  - #1473 (moved from Bugzilla 2074034): a string of digits corrupted ru→en.
  - Training configs for `az` and `tl` were added 2026-10-28 ("next26"), and Hy-MT2 and HY-MT3 are being evaluated as teachers (#1486, #1497). Expect new and retrained models in the catalog.
  - The README states, since 2026-08-13 (PR #1454), that "The model files are distributed under the MPL 2.0 license". Glossa's README already says the same.
- **Chrome built-in Translator API.**
  - Chrome stable was 159.0.8154.113 on 2026-12-17; 160 went to early stable on 2026-12-09. Chrome 160's release notes have no Translator change.
  - `create()` that needs a download rejects with `NotAllowedError` without user activation, and every pair reports "downloadable" until a site has created a translator for it.
  - `measureInputUsage()` and `translateStreaming()` exist. The API is `[Exposed=Window]`, so not in workers.
  - The draft's §6.1 "Untrusted model output" says output "can include markup even when the input was plain text; the model does not sanitize its output and is not a security boundary".
- **Edge.** Microsoft roadmap RM582260, "Private on-device translation for webpages": published 2026-12-04, in development, GA February 2027. It names Settings, downloadable language pairs and two admin policies (`TranslateEnabled`, `TranslationAllowedTypes`). No web or extension API is mentioned. Glossa's case on Edge will rest on bilingual display and Mozilla's model range.
- **Linguist (translate-tools/linguist, BSD-3, 1,102 stars).** The closest rival: an open-source extension with Bergamot built in.
  - v7.1.0 (2026-08-07) replaced the default translator with Google, added automatic fallback to another translator, and added telemetry ("does not collect any personal data or texts"). Fallback stays off for users who chose Bergamot.
  - Its offline language list is still the old short one (#624, "Update languages list for offline translator", open; in #603 a user lists Bulgarian, Czech, English, Estonian, French, Polish and Spanish). Glossa covers 59.
  - #623 (open, 2026-10-19): Bergamot translation hangs on Chromium, reproduced on Chrome and Helium.
  - #591 (open): a site with `.notranslate` on the root element leaves the reader confused about why nothing translates. Glossa has the same gap (G-72).
  - #612 (open): text in open shadow roots isn't translated. Glossa already walks open and closed roots.
  - Learn: user-defined ignore selectors per site (v7.0.1), Netflix subtitles. Avoid: telemetry and cloud fallback in a product sold on privacy.
- **TranslateLocally for the Browser (jelmervdl, MPL-2.0, 99 stars).** The earlier Bergamot extension, last pushed 2025-04-02. Its open requests (attributes #69, `lang` after translation #66, Firefox for Android #63) are things Glossa already does, apart from Android.
- **Immersive Translate.**
  - 1.35.2 (2026-11-13): "Local Translation" for Pro and Max members, using the browser's local translation.
  - 1.36.7 preview (2026-12-24): saves bilingual pages for offline reading.
  - #3498 (open) blames a following `sup` tag for a broken paragraph.
  - #1179, bilingual subtitles on more video sites, has 18 thumbs-up and has been open since 2023-12-04.
  - Learn: subtitles, saved pages. Avoid: membership gating of local translation.
- **kiss-translator (GPL-3).**
  - v2.2.0 (2026-11-09): local model hub, OCR, PDF and EPUB file translation, and a hover delay.
  - v2.2.9 (2026-12-13): Hy-MT3 1.8B on WebGPU and WASM, plus a Lite build.
  - v2.2.10 (2026-12-19): YouTube subtitle sentence splitting.
  - Its default keep selector is `code, cite, math, .math, .MathJax`.
- **read-frog.**
  - v1.58.0 (2026-11-05): Bilibili subtitles. v1.64.0 (2026-12-01): an "Open in Read Frog" button over the Chrome and Edge PDF viewer. v1.71.0 (2026-12-23) is the latest.
  - Its built-in Wikipedia rule excludes `.mw-editsection` and `.mw-cite-backlink`.
  - #1169 (Firefox for Android support): 6 thumbs-up, 23 comments.
- **TWP (Traduzir páginas web).** Has left `sup` untranslated since its #647, "The translation breaks the Wikipedia layout" (2023). `pageTranslator.js` carries the comment and the commented-out `"sup"`.
- **ryanlq/offline-bilingual-translator** (created 2026-11-15, Apache-2.0, 0 stars). A new Bergamot bilingual clone with Tesseract.js OCR. It confirms the niche and isn't a threat yet.
- **Lists and roundups.**
  - pluja/awesome-privacy's "Text translation" section lists Apertium, LibreTranslate, Linguist and Softcatalà, not Glossa.
  - browsers.to's 2026 translation roundup names Linguist the pick "if privacy or offline translation matters most" and describes it as collecting no personal data, which predates or misses v7.1.0's telemetry. Glossa isn't listed. Every ranked pick is a store install.

## Reported Issues

**Glossa tracker (read 2026-12-24: 1 open issue, 1 open PR, 3 closed).**
- **#5, open (2026-12-19). Wikipedia citations absorb translated prose.**
  - Setup: Brave on macOS, en→ja, bilingual.
  - 150 `sup.mw-ref.reference` elements with `white-space: nowrap` hold translated prose, which leaves gaps and horizontal overflow.
  - The reporter's breakpoint shows the engine response already moves prose into `cite-bracket` spans, and returns citation `data-glossa-id="17"` twice.
  - Marking `sup.reference, sup.mw-ref` as `translate="no"` before translating fixed every case.
  - Root cause in Glossa: `HOLD_SELECTOR` in `src/content/segmenter.ts` holds `code, kbd, samp, var, [translate="no" i], .notranslate`, plus the uncommitted non-text classes, and no citation markup. So the citation's inner spans go to the engine as alignable tags.
  - Live check, 2026-12-24, en.wikipedia.org/wiki/Genshin_Impact: 261 citation superscripts (Parsoid `sup.mw-ref.reference` and `sup.reference.nowrap`), 47 of 51 paragraphs carry citations, 3 paragraphs carry editor comments, one wrapping hidden prose.
- **PR #4, open, mergeable (2026-12-18, head `c07e4a5`).**
  - Upgrades happy-dom to 21.0.4, eslint to 10.15.0 and typescript-eslint to 8.76.0. The lockfile then resolves ws 8.23.2, brace-expansion 5.1.4, minimatch 11.0.13 and cross-spawn 7.1.2.
  - The PR reports 244 unit tests passing.
  - This is G-58's whole scope, plus the `ws` advisory that G-58 doesn't name.
- **Closed:** #1 (Chinese models on Chromium) closed 2026-12-11, and its reporter wrote "I confirm" on 2026-12-19. #3 (always translate a language) closed 2026-12-11. PR #2 (empty inline code into Japanese) merged 2026-12-07.

**Upstream reports that reach Glossa's engine or models.**
- **mozilla/translations#1488, open (filed 2026-11-18).** "bergamot-translator WASM: 'memory access out of bounds' when translating with a model created after a long translation with another model (Chromium, Firefox)".
  - Setup in the report: release v0.6.0, wasm sha256 `f38ef807636a7c994afedaab7ff8ffe0d590d21897f05139f747b80fd7bbe926`, `base-memory` es→en and en→fr, `max-length-break: 128`. Glossa's `engine.lock.json` pins the same hash and `bergamot.worker.ts` passes the same `max-length-break`.
  - Steps: translate a long es→en sentence, then create the en→fr model, then translate "." with it. Deterministic, 3 of 3 in Chromium, Firefox and WebKit. Creating en→fr before the first translation doesn't trigger it.
  - Cause (comment of 2026-12-05): the WASM constructor of `TextProcessor` never sets `maxLengthBreak_`, so a model built later reads whatever the heap holds. The commenter saw `16` in their own app, which cut sentences every 15 tokens ("l'année prochaine" became "the 'year next"), and `1` crashed the page. Setting it to 128 made output identical to a fresh engine. No fix PR yet (searched 2026-12-24).
  - In Glossa: `bergamot.worker.ts` keeps models by pair (up to 3) and builds a missing one into the running instance on `load-route`. A pivot route after a direct one (es→en, then es→fr through English), a mixed-language page, or the options page's Download all build a model after earlier translations. `tests/smoke/memory.smoke.mjs` runs exactly that sequence and checks only heap size. Confidence: Verified (same binary), Likely (Glossa affected), Needs live validation (G-70's acceptance carries the reproduction).
  - Separately, a trap inside `service.translate` is caught by the worker's `onmessage` and returned as an ordinary error. `EngineHost.translate` restarts only when the worker died (`workerDied`), so the broken instance keeps serving until the idle timer closes it (G-71).
- **mozilla/translations#1489** (moved from Bugzilla 2094646): ro→en replaces Google Maps icon glyphs with invented words. Google Maps' page CSS defines `.google-symbols { font-family: 'Google Symbols' }` (fetched 2026-12-24). The uncommitted G-12 hold matches only `[class*="material-icons"], [class*="material-symbols"]`, so it would miss Maps.
- **mozilla/translations#1473** (moved from Bugzilla 2074034): a string of digits corrupted ru→en. Supports G-62.
- **mozilla/translations#1487:** en→ru corrupted text on ChatGPT pages in Firefox. A maintainer couldn't reproduce it, so no item.

**Probes run for this pass (read-only, no repo code executed).**
- A copy of `PROTECTED_PATTERN` from `src/content/segmenter.ts`, run on sample strings:
  - `DE89 3704 0044 0532 0130 00` gives four separate holds and leaves `DE89` and `00` to the engine.
  - `GB29 NWBK 6016 1331 9268 19` gives three holds. `ES9121000418450200051332` gives none.
  - `+34 912 345 678` gives none, and `+1 (555) 123-4567` holds only `4567`.
  - A spaced 16-digit card number becomes four unrelated holds.
  - The `1.2.3` of `v1.2.3` and ISO dates are held whole.
- Mozilla registry census: seven catalog model records are missing from the registry by hash. Only az→en 3.1 is the newest version of its pair (G-56, unchanged since 2026-12-07). en↔tl 3.0 and en↔ug 3.1 are present.
- Code read of `translatePage` in `src/content/content.ts`: with `translate="no"` or `.notranslate` on `<html>`, `collectSegments` returns nothing, and `controller.state.translated = controller.state.lastError === null || controller.state.blocksDone > 0` marks the page translated with 0 blocks and no message.

**Demand signals:**
- Pages mixing languages without declaring them: Bugzilla 1952764, and a Hacker News comment (2026-07-20) naming Chrome's mixed-language detection as part of why that reader stays on Chrome.
- Bilingual video subtitles: immersive #1179, read-frog v1.58.0, kiss v2.2.10.
- Firefox for Android: read-frog #1169, TranslateLocally #63.

## Security, Privacy, and Reliability

- **Engine defect in the pinned binary (#1488).** Silent sentence chopping and crashes for models built after earlier work in one instance. Mitigation that needs no change to Mozilla's binary: build every model on a fresh instance (G-70), and restart on any trap (G-71). When Mozilla publishes a `translations-wasm-v2` record with the fix, bump `engine.lock.json` and drop the workaround.
- **Engine output sanitising is a denylist** (`parseFragment` in `src/content/renderer.ts`). The fix is an allowlist built from the unit's own numbered markup (G-61). The Translator API draft (§6.1) says model output is untrusted markup, and the optional Chrome engine sends page HTML to that model. Specific gaps aren't listed in this public file.
- **Number integrity.** Account and phone numbers are protected only in 4-digit fragments (probe above). The text between fragments goes through the same Mozilla models, and Firefox, which holds no digits at all, lost characters and digits in Bugzilla 2104219 and mozilla/translations#1473. Holding the whole run is G-62.
- **Development-dependency advisories.** None of these packages ships in the extension. PR #4 resolves all five.

  | Advisory | Package and range | Fixed in | Published |
  |---|---|---|---|
  | GHSA-834v-8h66-3h79 (high) | happy-dom >=17.0.0 <=21.0.3 | 21.0.4 | 2026-10-23 |
  | GHSA-c8p4-j97h-3vg8 (high, SSRF through iframe and stylesheet loading while parsing HTML) | happy-dom <=20.14.6 | 21.0.0 | 2026-10-28 |
  | GHSA-5fpq-26gf-qwcr (medium) | happy-dom <=20.14.5 | 20.14.6 | 2026-10-28 |
  | GHSA-q2hr-2g5m-vwhr (medium) | brace-expansion >=4.0.0 <5.0.12 | 5.0.12 | 2026-09-29 |
  | GHSA-37g9-w4hg-h9qr (high) | ws >=8.0.0 <8.23.0 | 8.23.0 | 2026-12-01 |

  - The main lockfile has happy-dom 20.14.3, brace-expansion 5.0.9 and ws 8.21.3.
  - happy-dom 21.0.0 (2026-10-11) "Disables CSS and IFrame loading by default". No unit test references a frame or stylesheet, but the suite run on PR #4 is the check.
- **Chrome engine reliability.**
  - A block over Chrome's input quota comes back empty with a "too long" notice (`describeFailure` in `src/engine/chrome-translator.ts`). `measureInputUsage()` would let the block be split instead (G-67).
  - The first-download stall on fresh profiles is G-59.
- **Privacy.** No change. Glossa sends nothing but model requests. A diagnostics report (G-68) must stay on the device: clipboard only, built on a click.
- **Supply.** Model files are hash-checked against the catalog after download, and the model license is now stated upstream (MPL-2.0).

## Architecture Assessment

- **`src/engine/engine-host.ts` and `src/engine/bergamot.worker.ts`.**
  - The host restarts only for a worker that died (`onerror`). A trap inside `service.translate` comes back as `{ ok: false }`, so the instance it poisoned stays in use. The worker should flag `RuntimeError` as fatal.
  - Models are built lazily into a long-lived instance. Until #1488 is fixed upstream, the host has to know whether the instance has translated anything and start a fresh one before building a new model.
- **`src/content/segmenter.ts`.**
  - `HOLD_SELECTOR` decides what reaches the engine as opaque. The uncommitted working tree adds `NON_TEXT_SELECTOR` (MathJax, KaTeX, `math`, Material icon classes). Citation markers and `.google-symbols` belong there too.
  - Element holds get no `data-glossa-pad`, so `repairInlineSpacing` in `renderer.ts` pads both sides whenever a letter touches. Text-run holds already record their pad sides (`PAD_ATTRIBUTE` in `protectText`).
  - `serializeUnit` returns `element.innerHTML` on the fast path and `clone.innerHTML` otherwise, comments included either way.
  - `PROTECTED_PATTERN` knows URLs, emails, dotted or dashed number groups and runs of 4+ digits. It has no IBAN, phone or card shape.
- **`src/content/renderer.ts`.** `parseFragment` places a repeated hold placeholder as a second copy on purpose. Footnote markers need the opposite rule. `mergeLiveElements` keeps engine-invented elements as copies, which is what lets the allowlist (G-61) be the single gate.
- **`src/content/content.ts`.** `translateByLanguage` groups units only by declared `lang`; undeclared blocks join the page's language. `translatePage` has no notion of a page that opted out as a whole.
- **`src/shared/languages.ts`.** The static English `NAMES` table is deliberate (its header rejects `Intl.DisplayNames` for script-tagged codes). It lacks `tl` and `ug`, and `RTL` (ar, fa, he, ur) lacks `ug`. The options page builds its lists from `knownLanguageCodes()` (`fillLanguages` calls at `options.ts` lines 295, 299 and 332). `normalizeLanguageTag` in `catalog.ts` maps `iw` but not `fil`.
- **Tests.**
  - `tests/engine-host.test.ts` has no case for a worker that answers with a trap. `tests/bergamot-worker.test.ts` fakes Bergamot, so neither can see #1488; only a browser smoke can.
  - `tests/segmenter.test.ts` "renderer strips scripts and event handlers from a translated fragment" covers only the denylist.
  - The 11 uncommitted layout fixtures have no citation, footnote, HTML-comment or `.google-symbols` case.
- **Toolchain.** TypeScript is pinned at 6.0.3. TypeScript 7.1.2 is out, but typescript-eslint 8.77.0 still declares `typescript >=4.8.4 <6.1.0`.
- **Repository hygiene.** No `.github` directory, CONTRIBUTING or SECURITY file is tracked, while two outside contributors have sent PRs (G-74).
- **Category coverage.** Accessibility: no new gap found; the axe smoke passed at the 2026-12-07 release. Multi-user: not applicable to a single-profile extension. Plugin ecosystem: no fit, the engine set is deliberately closed. Settings migration: no format change proposed.

## Rejected Ideas

- **Local LLM engine in the extension** (kiss-translator's Hy-MT3 1.8B on WebGPU and WASM). The weights are far larger than Bergamot's ~25 MB and come from hosts outside Mozilla's catalog and registry, which breaks the "only Mozilla's hosts" promise.
- **Image OCR** (Tesseract.js in kiss-translator and ryanlq's clone). Needs traineddata from a non-Mozilla host.
- **Saving bilingual pages for offline reading** (Immersive 1.36.7 preview). A reader can print the translated page.
- **Cloud fallback when the offline engine fails** (Linguist v7.1.0). Contradicts the no-cloud promise.
- **Setting `maxLengthBreak_` from JavaScript after each model is built** (the diagnostic in #1488's thread). Depends on the binary's memory layout and isn't a supported API. The fresh-instance workaround (G-70) needs neither.
- **Building bergamot-translator ourselves with the fix.** Breaks the hash pin against Mozilla's Remote Settings record and the byte-for-byte source archive. Wait for Mozilla's record.
- **Firefox trialML or an engine bridge.** Firefox is removing the trialML WebExtensions API (Bugzilla 2030520, fixed for 164).
- **Still rejected, unchanged since 2026-09-10:** fastText identification, WASM threads, `mozIntGemm` and quality scores.
- **Native `DecompressionStream("zstd")`.** Still off by default in Firefox and absent in Chrome; keep fzstd.
- **TypeScript 7 now.** typescript-eslint 8.77.0 caps TypeScript below 6.1.0.
- **Keyboard shortcuts and confirmation prompts** (requested in competitor trackers). Owner rule: click-only controls, immediate action plus a toast.
- **Telemetry or remote error reporting.** Contradicts the product promise; G-68 is the local alternative.

## Sources

Glossa
- https://github.com/SysAdminDoc/Glossa
- https://github.com/SysAdminDoc/Glossa/issues/5
- https://github.com/SysAdminDoc/Glossa/pull/4
- https://github.com/SysAdminDoc/Glossa/issues/1
- https://github.com/SysAdminDoc/Glossa/issues/3
- https://github.com/SysAdminDoc/Glossa/releases

Mozilla engine, catalog and models
- https://github.com/mozilla/translations/issues/1488
- https://github.com/mozilla/translations/issues/1489
- https://github.com/mozilla/translations/issues/1473
- https://github.com/mozilla/translations/issues/1487
- https://github.com/mozilla/translations/issues/1434
- https://github.com/mozilla/translations/pull/1454
- https://github.com/mozilla/translations/issues/1497
- https://github.com/mozilla/translations/commits/main
- https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models-v2/records
- https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-wasm-v2/records
- https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/db/models.json
- https://raw.githubusercontent.com/mozilla-firefox/firefox/main/toolkit/components/translations/content/translations-document.sys.mjs
- https://www.firefox.com/en-US/firefox/158.0/releasenotes/
- https://www.firefox.com/en-US/firefox/160.0/releasenotes/

Bugzilla
- https://bugzilla.mozilla.org/show_bug.cgi?id=2104219
- https://bugzilla.mozilla.org/show_bug.cgi?id=2094646
- https://bugzilla.mozilla.org/show_bug.cgi?id=2074034
- https://bugzilla.mozilla.org/show_bug.cgi?id=1908933
- https://bugzilla.mozilla.org/show_bug.cgi?id=1952764
- https://bugzilla.mozilla.org/show_bug.cgi?id=1844096
- https://bugzilla.mozilla.org/show_bug.cgi?id=2030520

Platform and standards
- https://webmachinelearning.github.io/translation-api/
- https://developer.chrome.com/docs/ai/translator-api
- https://chromiumdash.appspot.com/fetch_releases?channel=Stable&platform=Windows&num=4
- https://chromestatus.com/release-notes/160
- https://chromereleases.googleblog.com/2026/12/early-stable-update-for-desktop_01645175185.html
- https://mc.merill.net/message/RM582260
- https://www.w3.org/TR/dpub-aria-1.1/
- https://en.wikipedia.org/wiki/Genshin_Impact
- https://www.google.com/maps

Dependencies and advisories
- https://github.com/advisories/GHSA-834v-8h66-3h79
- https://github.com/advisories/GHSA-c8p4-j97h-3vg8
- https://github.com/advisories/GHSA-5fpq-26gf-qwcr
- https://github.com/advisories/GHSA-q2hr-2g5m-vwhr
- https://github.com/advisories/GHSA-37g9-w4hg-h9qr
- https://github.com/capricorn86/happy-dom/releases/tag/v21.0.0
- https://registry.npmjs.org/typescript-eslint/latest
- https://registry.npmjs.org/typescript/latest

Competitors
- https://github.com/translate-tools/linguist/releases/tag/v7.1.0
- https://github.com/translate-tools/linguist/issues/623
- https://github.com/translate-tools/linguist/issues/624
- https://github.com/translate-tools/linguist/issues/603
- https://github.com/translate-tools/linguist/issues/591
- https://github.com/translate-tools/linguist/issues/612
- https://github.com/jelmervdl/translatelocally-web-ext/issues
- https://support.brave.app/hc/en-us/articles/8963107404813-How-do-I-use-Brave-Translate
- https://raw.githubusercontent.com/FilipePS/Traduzir-paginas-web/master/src/contentScript/pageTranslator.js
- https://github.com/FilipePS/Traduzir-paginas-web/issues/647
- https://raw.githubusercontent.com/mengxi-ream/read-frog/main/src/utils/site-rules/built-in/rules.json
- https://github.com/mengxi-ream/read-frog/releases
- https://github.com/mengxi-ream/read-frog/issues/1169
- https://raw.githubusercontent.com/fishjar/kiss-translator/master/src/config/rules.js
- https://github.com/fishjar/kiss-translator/releases
- https://github.com/immersive-translate/immersive-translate/issues/3498
- https://github.com/immersive-translate/immersive-translate/issues/1179
- https://immersivetranslate.com/docs/CHANGELOG/
- https://github.com/ryanlq/offline-bilingual-translator

Community and lists
- https://news.ycombinator.com/item?id=48985260
- https://github.com/pluja/awesome-privacy
- https://browsers.to/extensions/translation

## Open Questions

- **Store listing (G-73).** Recommend: publish Glossa to the Chrome Web Store and Edge Add-ons under the existing publisher account, because a store install is the only permanent, auto-updating install a Chromium user can get (the README's own CRX note), every extension in the 2026 roundups is a store install, and the README already carries a section written for store reviewers. Risk: review of the model downloads, which that section already answers (models are data, hash-checked). Fallback if the answer is no: keep the release ZIP and say in the README why there's no store version.
- **Signed Firefox build (G-05).** Still blocked on an AMO API key, which needs the owner to pick a Mozilla account and accept the distribution agreement (`Roadmap_Blocked.md`). Recommend: create the key and sign the next release unlisted, because temporary add-ons vanish on restart and the package already lints clean and rebuilds byte for byte. Fallback: keep the temporary-install instructions.
