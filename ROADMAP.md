# Roadmap

Open work only. Items come from the 2026-09-10 research pass (see RESEARCH.md) and from what the first scaffold left unfinished. Ordered by priority, then by root-cause fixes before polish.

## P2

- [ ] G-12 — Layout-safety regression suite
  Why: broken layouts are the most reproducible complaint class for every competitor. A public list of sites rendered correctly is a checkable differentiator.
  Research note 2026-09-10: seed the fixture list from competitor defects: Wikipedia infobox with an excluded descendant (immersive-translate #2997), MathJax on IEEE and ar5iv (TWP #704), Reddit comment box (kiss #670), YouTube sidebar rail (kiss #561), Mastodon root `notranslate` with per-post `translate` (TWP #651), Svelte empty text-node placeholders (TWP #393), Google News icon-font ligatures (translatelocally #4), `<ruby>` (Bugzilla 1947054), inline-block card grids (local probe 2026-09-10).
  Touches: tests/fixtures (Wikipedia, MDN, GitHub, Hacker News snapshots), tests/smoke
  Acceptance: each fixture translates with no horizontal overflow and no element moving more than a set threshold, measured by Playwright.
  Complexity: M

- [ ] G-56 — A catalog model the bucket's registry does not list yet
  Why: on Chrome and Edge a model can only come from Mozilla's bucket, and the bucket's registry (`db/models.json`) can trail the catalog. Azerbaijani to English 3.1 has been in the catalog since 2026-10-06 and was still missing from the registry on 2026-12-07, under any name or hash, so that one direction stops with "not available from Mozilla's model registry in this browser". It was the only one of 115 pair versions checked that day.
  Evidence: found while fixing #1, by matching every catalog model hash against the registry. English to Azerbaijani 3.1 is listed, so this is lag and not policy.
  Touches: src/engine/model-store.ts, src/shared/catalog.ts, src/popup
  Acceptance: a pair whose newest model the registry lacks either installs the newest version the registry does hold, or says in the popup that Mozilla has not published it for this browser yet, with the mirror setting named as the way around.
  Complexity: S

- [ ] G-57 — Let the engine see held inline code as context
  Why: a held `code`, `kbd` or glossary term reaches the engine as a placeholder it never reads, the way Firefox does it, so the sentence is translated with a hole in it. Most pairs cope. Spanish to English turned "ejecuta `npm install` en la terminal" into "`npm install` runs on the terminal", where the old split-at-the-tag behaviour happened to read better.
  Evidence: browser smoke, 2026-12-07, after #2. Japanese gains far more from the hold than Spanish loses (22 of 27 code elements came back empty before it).
  Touches: src/content/segmenter.ts, src/content/renderer.ts
  Acceptance: measured on the fixture set for at least es, de, ja and zh. If sending the held text as readable context and still restoring the page's own node by number scores better without duplicating or dropping holds, ship it. If not, record the numbers and close.
  Complexity: M

- [ ] G-58 — Refresh the two test-only packages GitHub has advisories for
  Why: happy-dom (the DOM the unit tests run in) and brace-expansion had 4 high and 3 moderate advisories open on 2026-12-07. Both are development dependencies and neither ships in the extension, so nobody using Glossa is exposed, but the tests do parse fixture HTML with happy-dom.
  Evidence: the advisory list on the repository, read after the 2026-12-07 push. happy-dom is fixed in 21.0.4, brace-expansion in 5.0.12.
  Touches: package.json, package-lock.json, and any unit test that leans on happy-dom 20 behaviour (21 is a major version)
  Acceptance: both advisories close and the unit suite passes on the new versions.
  Complexity: S

- [ ] G-59 — Chrome engine: a pack Chrome never delivers leaves the page waiting with no error
  Why: on Chrome 158, a profile that has never finished a Translator download gets its first one refused (NotSupportedError after about a minute) or never answered, whoever asks, a plain web page included. Through Glossa the offscreen document's create() then never settles, so the page sits with every block pending and nothing tells the reader. Once Chrome has finished one download, the whole path works: the popup hands over at 0% and the page is translated in seconds.
  Evidence: release check on 2026-12-07 with Chrome 158.0.8127.89 headless. The chrome-engine smoke stalled six times in a row on fresh profiles, and warm-up downloads on fresh profiles were refused 7 of 9 times, from web pages and extension pages alike. The same smoke passed in 13 s on a profile with one finished download. Chrome 153 didn't do this in September. Playwright's default `--disable-component-update` also stops all component traffic (none at all in the net log), although the September runs passed with it.
  Touches: src/engine/chrome-translator.ts (bound a claimed create() that reports nothing), src/engine/engine-host.ts, src/popup/popup.ts (say Chrome didn't deliver the pack and offer to try again), tests/smoke/chrome-engine.smoke.mjs (drop `--disable-component-update`, start from a profile that has finished a download)
  Acceptance: a pack Chrome refuses or never delivers ends in a readable message within a few minutes, the popup offers to try again, and the chrome-engine smoke passes three runs in a row on Chrome 158 or later.
  Complexity: M

## P3

- [ ] G-15 — Optional self-hosted LibreTranslate endpoint
  Why: no maintained LibreTranslate extension exists; the server has 16k stars and Simple Translate's request for it has been open since 2021.
  Touches: engine interface from G-06, options (endpoint URL, optional host permission for it)
  Acceptance: with an endpoint set, the page translates through it and the request goes only to that host.
  Complexity: M

- [ ] G-16 — PDF translation in the browser's viewer
  Why: repeatedly requested, poorly served. Needs a text-layer approach rather than DOM replacement.
  Complexity: XL

- [ ] G-17 — Firefox for Android
  Research note 2026-09-10: needs `browser_specific_settings.gecko_android` (Firefox Android 113+) or the listing is desktop-only; `background.scripts` is correct because background service workers are unsupported there; WASM SIMD exists on arm64 only (Firefox 90, Bugzilla 1625130), never arm32, so armeabi-v7a devices must get a readable "unsupported CPU" error (G-28); the catalog's Android-gated `base-memory` records (G-25) are the ones Firefox Android uses; `data_collection_permissions` needs Firefox Android 142.
  Why: as of 2026-09-10 nothing offline works on mobile. Firefox Android supports MV3 extensions and the engine needs SIMD, which recent phones have.
  Acceptance: the Firefox build installs on Firefox Android and translates the fixture.
  Complexity: L

## Research-Driven Additions

Added 2026-09-10 from the research pass in RESEARCH.md. Ids continue from G-17.

### P0

### P1

### P2

- [ ] P2 — G-43 — Progressive per-sentence rendering
  Why: long paragraphs appear all at once after the whole batch returns; the engine already reports sentence byte ranges that would let the first sentence render early.
  Evidence: v0.6.0 embind surface exposes `Response.size()`, `getSourceSentence(i)`, `getTranslatedSentence(i)` (`inference/wasm/bindings`, verified 2026-09-10); translatelocally #26.
  Touches: src/engine/bergamot.worker.ts (return sentence ranges), src/content/renderer.ts (fill a block sentence by sentence)
  Acceptance: on the 500-paragraph fixture the first visible sentence renders before the batch completes, measured in the smoke.
  Complexity: M

### P3

- [ ] P3 — G-45 — Main-content-first mode
  Why: Immersive Translate's most praised behaviour is translating the article body and leaving chrome alone; Readability.js is MPL-licensed and already shipped by Firefox and trialled by Chrome.
  Evidence: immersive-translate feature list; mozilla/readability (candidate scoring on text length, link density, class patterns).
  Touches: src/content/segmenter.ts (optional Readability pass to rank units), src/options
  Acceptance: with the mode on, a Wikipedia fixture translates the article before navigation and sidebars, and a setting disables it.
  Complexity: M

- [ ] P3 — G-55 — Hold only the matched part of a partly matched inline tag
  Why: a split-run hold must carry exactly the matched text, so when the tag at one end also holds other words (`https://ejemplo.<b>es y disfruta de la tienda</b>`) the run falls back to per-node protection. The prose stays translatable, but only the head of the address is protected, and the tail inside the tag reaches the engine as ordinary text.
  Evidence: adversarial review 2026-09-10 (finding 1 on 848e4a8) and its fix; `protectRunsAcrossTags` in src/content/segmenter.ts.
  Touches: src/content/segmenter.ts (split the partly matched element at the run boundary, cloning it the way Range.extractContents does, so the matched part is held and the rest stays prose), src/content/renderer.ts (put the split element back whole on restore), tests/split-protected.test.ts
  Acceptance: in both review probes the neighbouring prose still reaches the engine and the whole address comes back byte for byte, in both display modes, with the page's tag intact after "show original".
  Complexity: M

- [ ] P3 — G-52 — Make the Firefox smoke's "page translated" wait independent of language groups
  Why: the smoke brings the page tab to the front until no unit is `pending`, but `translateByLanguage` marks one language group pending at a time, so on a profile with a second route installed the wait can pass between groups and the popup tab hides the page again mid-run. A fresh profile never has a second route, so it does not bite today.
  Evidence: adversarial review 2026-09-10 (finding 9); `select_tab` wait in tests/smoke/firefox.smoke.py.
  Touches: tests/smoke/firefox.smoke.py (wait on a completion signal the content script exposes, or read the popup's state from the chrome context without selecting its tab)
  Acceptance: the smoke passes with an Arabic to English model already installed.
  Complexity: S

- [ ] P3 — G-46 — Learner hover delay for the selection popover
  Why: a configurable delay before the translation appears lets a learner guess first; it is the one idea in the hover-translator category with sustained praise.
  Evidence: TransOver (100k users, delay setting); Reverso's idiom auto-expansion.
  Touches: src/content/content.ts (depends on G-07), src/options
  Acceptance: with a 2 s delay set, the popover shows the source first and fills the translation after the delay.
  Complexity: S

## Research-Driven Additions — 2026-12-24

Added 2026-12-24 from the research pass in RESEARCH.md. Ids continue from G-59.

### P1

- [ ] P1 — G-60 — Hold citation and footnote markers whole, once, and with no added space
  Why: issue #5. Wikipedia's citation superscripts reach the engine as ordinary inline markup. Prose gets aligned into their `cite-bracket` spans, 150 `nowrap` superscripts fill with translated text, the layout gains blank areas and overflows sideways, and one citation comes back twice. Marking them `translate="no"` fixed every case for the reporter. 47 of the 51 paragraphs in the reporter's article carry citations, so this hits most MediaWiki articles.
  Evidence: #5 (Brave, en→ja, bilingual) and its workaround. en.wikipedia.org/wiki/Genshin_Impact on 2026-12-24 has 261 citations (Parsoid `sup.mw-ref.reference` and `sup.reference.nowrap`). Firefox's merge code notes elements the engine duplicates "on Wikipedia articles" (`translations-document.sys.mjs`). TWP left `sup` untranslated after its #647, kiss-translator keeps `cite`, and read-frog's Wikipedia rule excludes `.mw-cite-backlink`. DPUB-ARIA 1.1 `doc-noteref` is the standard role for a footnote reference.
  Touches:
  - src/content/segmenter.ts `HOLD_SELECTOR`: add citation markup (`sup.reference`, `sup.mw-ref`, `[role="doc-noteref"]`), not every `sup`. The uncommitted G-12 work edits the same line, so land them together.
  - src/content/segmenter.ts `serializeUnit`: record pad sides on element holds, the way `protectText` does for text runs.
  - src/content/renderer.ts `parseFragment`: drop a repeated placeholder for a footnote marker instead of placing a second copy.
  - tests/fixtures/layout: a citations fixture with Parsoid and legacy markup, `doc-noteref`, and a citation right after a CJK sentence.
  - tests/segmenter.test.ts.
  Acceptance: on the fixture and the live article, en→ja and en→de, in both display modes:
  - Every citation's text is byte-identical to the source and appears exactly as often as in the source.
  - No citation element contains translated prose.
  - No space is inserted between a sentence and its citation where the source had none.
  - The layout smoke reports no new horizontal overflow.
  Complexity: M

- [ ] P1 — G-70 — Build every model on a fresh engine instance until Mozilla ships a fixed engine
  Why: the Bergamot build Glossa pins has an open defect: a model built after earlier translations in the same WebAssembly instance reads a leftover value for `max-length-break`, so it either traps with "memory access out of bounds" or quietly cuts sentences every 15 or so tokens ("l'année prochaine" became "the 'year next" in the reporter's app). Glossa's worker keeps up to three models and builds a missing one into the running instance on `load-route`. A pivot route after a direct one (es→en, then es→fr through English), a mixed-language page, or the options page's Download all build a model after earlier work. The memory smoke runs exactly that sequence and checks only heap size, so nothing would notice the worse output.
  Evidence:
  - mozilla/translations#1488 (open, filed 2026-11-18): deterministic in Chromium, Firefox and WebKit. Creating the second model before the first translation doesn't trigger it.
  - The 2026-12-05 comment on #1488 traces it to the WASM `TextProcessor` constructor never setting `maxLengthBreak_`. No fix PR as of 2026-12-24.
  - `vendor/bergamot/engine.lock.json` pins wasm sha256 `f38ef807636a7c994afedaab7ff8ffe0d590d21897f05139f747b80fd7bbe926`, the binary named in the report, and `bergamot.worker.ts` passes the same `max-length-break: 128`.
  Touches:
  - src/engine/engine-host.ts `ensureRoute`: when the route needs a model the worker doesn't hold and this worker has run any translation, terminate it, start a fresh one, and load every model of the route before its first translation. A route whose models are all loaded keeps the worker.
  - src/engine/bergamot.worker.ts: report in `status` whether the instance has translated anything, so the host doesn't have to guess.
  - tests/engine-host.test.ts.
  - tests/smoke/memory.smoke.mjs, or a new engine smoke that compares output.
  Acceptance:
  - Unit: with a stub worker, translating es→en and then asking for es→fr starts a new worker before en→fr is loaded. Asking for es→en again doesn't.
  - Smoke: a fixed Spanish paragraph translated es→fr on a fresh profile, and again after a long es→en batch in the same session, comes back byte-identical.
  - The exact sequence from #1488 (es→en "Aunque llovía a cántaros, los niños salieron a jugar al jardín y volvieron empapados pero felices.", then en→fr ".") doesn't trap.
  - The memory smoke's peak heap doesn't rise.
  - When Mozilla publishes a `translations-wasm-v2` record with the fix, bump `engine.lock.json` and remove the workaround in the same change.
  Complexity: M

- [ ] P1 — G-71 — Treat a WebAssembly trap as a dead engine: restart the worker and retry once
  Why: the worker's `onmessage` catches every exception from `service.translate` and answers `{ ok: false }`, so a `RuntimeError: memory access out of bounds` reaches `EngineHost.translate` as an ordinary error. There `workerDied` is false, so nothing restarts, and the same broken instance serves every later batch until the idle timer closes it. #1488 shows such traps can be deterministic for some inputs, and G-70 removes only the trigger we know about.
  Evidence: mozilla/translations#1488; code read of `translate` in src/engine/engine-host.ts (`workerDied = workerBefore !== null && this.worker === null`, `MAX_RESTARTS = 1`) and of the `onmessage` catch in src/engine/bergamot.worker.ts.
  Touches: src/engine/bergamot.worker.ts (answer a `WebAssembly.RuntimeError` with `fatal: true` and refuse further work), src/engine/engine-host.ts (on a fatal answer terminate the worker and clear `loadedRoutes`, so the existing one-retry path runs on a fresh instance), tests/engine-host.test.ts, tests/bergamot-worker.test.ts.
  Acceptance:
  - Unit: a stub worker that answers one `RuntimeError` is terminated, a new worker is started, the route is loaded again, and the retried batch's result is returned.
  - Two traps in a row end in a readable error for that batch, and the next batch starts on a fresh worker.
  - An ordinary "Route ... is not loaded" answer still takes the reload path with no restart.
  Complexity: S

- [ ] P1 — G-61 — Accept only the unit's own markup back from the engine
  Why: `parseFragment` in src/content/renderer.ts cleans the engine's HTML with a denylist, then imports the rest into the page. The Translator API draft says model output can contain markup the input did not have, and that the model is not a security boundary. The optional Chrome engine sends page HTML to that model, so whatever it invents lands in the page. An allowlist makes the renderer safe whatever either engine returns.
  Evidence: Translator API draft (Community Group report, 2026-11-09), §6.1 "Untrusted model output"; reading of `parseFragment` at HEAD `6eef4b7`. The specific gaps are recorded outside this public file.
  Touches:
  - src/content/renderer.ts `parseFragment`: run the allowlist before the page's held nodes are put back. Keep an element only if it is a hold placeholder or carries a `data-glossa-id` the source unit has with the same tag name. Keep an attribute only if that source element has it, and a URL-bearing attribute only if its value is byte-identical. Unwrap everything else to its text.
  - tests/segmenter.test.ts, next to "renderer strips scripts and event handlers from a translated fragment".
  Acceptance:
  - Unit tests feed `parseFragment` an engine answer with elements and attributes that are absent from the source unit. None of them reaches the page; their text does.
  - The existing renderer and segmenter tests pass. Two stub engine answers in tests/segmenter.test.ts carry elements with no `data-glossa-id`, which the allowlist unwraps, so they first get the ids a real engine hands back: "renderer bilingual mode appends a block and restore removes it" and "renderer strips scripts and event handlers from a translated fragment".
  - The chromium and firefox smokes pass.
  Complexity: M

- [ ] P1 — G-62 — Hold IBANs, card numbers and international phone numbers as one run
  Why: `PROTECTED_PATTERN` in src/content/segmenter.ts holds these only in pieces:
  - An IBAN becomes four separate 4-digit holds, and its country code, check digits and short tail go to the engine.
  - An unspaced IBAN and `+34 912 345 678` are not held at all.
  - A spaced card number becomes four unrelated holds.
  Whatever is not held goes through the same Mozilla models Firefox uses, and Firefox, which holds no digits at all, has been seen to drop or change characters in account numbers.
  Evidence:
  - Bugzilla 2104219 (filed 2026-12-10): Firefox page translation altered an IBAN, BIC and beneficiary name in webmail, and the IBAN came out 21 characters instead of 22.
  - Bugzilla 2074034: digits corrupted, ru→en.
  - Probe of a copy of `PROTECTED_PATTERN` on 2026-12-24; results in RESEARCH.md.
  Touches:
  - src/content/segmenter.ts, `PROTECTED_PATTERN` and the run finder `findRuns`:
    - an IBAN shape checked with mod-97;
    - a card-number shape checked with Luhn;
    - a phone shape that starts with `+` and allows spaces, dots, dashes and one parenthesised group.
  - tests/split-protected.test.ts or tests/segmenter.test.ts.
  Acceptance:
  - Unit tests show each of these held as a single run and restored byte for byte: `DE89 3704 0044 0532 0130 00`, `ES9121000418450200051332`, `GB29 NWBK 6016 1331 9268 19`, `+34 912 345 678`, `+1 (555) 123-4567`, and a spaced Luhn-valid 16-digit card number.
  - A sentence containing a look-alike with a failing checksum is still translated.
  - Existing version, date, URL and email holds are unchanged.
  Complexity: S

### P2

- [ ] P2 — G-63 — Filipino and Uyghur: names, right-to-left, and the `fil` tag
  Why: Mozilla's catalog added en↔tl 3.0 and en↔ug 3.1 on 2026-10-06 with no filter, and Firefox 158 lists Filipino. They are the only 2 of the catalog's 59 language codes missing from the static `NAMES` table in src/shared/languages.ts. As a result:
  - The options page's target, always-translate and never-translate lists, built from `knownLanguageCodes()`, cannot offer them.
  - The popup shows the raw codes `tl` and `ug`.
  - Uyghur is written in Arabic script but is not in `RTL`, so its translations get `dir="ltr"`.
  - A page tagged `lang="fil"` is not mapped to `tl`.
  Evidence: translations-models-v2 records read 2026-12-24 (both pairs in both directions, empty `filter_expression`, all present in the GCS registry); Firefox 158 release notes; the `fillLanguages` calls in `options.ts` at lines 295, 299 and 332; `catalog.ts` `normalizeLanguageTag`.
  Touches: src/shared/languages.ts (`NAMES`, `RTL`), src/shared/catalog.ts (`normalizeLanguageTag`: `fil` → `tl`), tests.
  Acceptance:
  - The options target list offers Filipino and Uyghur by name.
  - An en→ug block carries `dir="rtl"` (renderer `labelLanguage`).
  - `normalizeLanguageTag("fil")` returns `tl`.
  - A unit test lists the 59 catalog codes and asserts each has a name in `NAMES`.
  Complexity: S

- [ ] P2 — G-64 — Leave HTML comments out of what the engine sees
  Why: `serializeUnit` in src/content/segmenter.ts sends the unit's markup with its comments, both on the fast path (`element.innerHTML`) and on the clone path. The engine has to carry each comment around words it is reordering. Firefox has the same defect open, and Wikipedia editors leave comments beside citations, one of them wrapping hidden prose.
  Evidence: Bugzilla 1908933, "Comments in inline tags cause issues with alignments" (NEW). On en.wikipedia.org/wiki/Genshin_Impact, 3 of 51 paragraphs have comments next to citations (2026-12-24). A grep of src for `<!--`, `COMMENT_NODE`, `createComment` and `SHOW_COMMENT` found no comment handling (2026-12-24).
  Touches: src/content/segmenter.ts (`serializeUnit`: serialise a clone without comment nodes whenever the unit contains one), tests/segmenter.test.ts.
  Acceptance:
  - A unit with a comment between two inline elements is sent with no comment.
  - Its translation renders with the same elements, in the same order, as a comment-free copy of the unit.
  - "Show original" leaves the page's comments where they were.
  Complexity: S

- [ ] P2 — G-72 — Say so when a page opts out of translation as a whole, and offer to translate it anyway
  Why: with `translate="no"` or the `notranslate` class on `<html>` or `<body>`, `collectSegments` returns nothing, and `translatePage` in src/content/content.ts then sets `controller.state.translated = controller.state.lastError === null || controller.state.blocksDone > 0`, which is true with 0 blocks. The popup offers "Show original" for a page that never changed and says nothing about why. Linguist users hit the same wall. Honouring the page's opt-out stays the default; the reader just gets told, and gets a one-time way past it.
  Evidence: Linguist #591 ("Translation of a website with a .notranslate class on the HTML element", open since 2025-10-22, maintainer: "this case show how user may be confused"); code read of `translatePage` and `isProtected` in src/content/segmenter.ts at HEAD `6eef4b7`.
  Touches: src/content/content.ts (when the root is protected and nothing was collected, set a `pageOptedOut` notice instead of marking the page translated), src/content/segmenter.ts (an option that ignores a protection set on `html` or `body` only, while every `translate="no"` inside stays held), src/popup/popup.ts (the notice and a "Translate anyway" button for this one run), the six `_locales` message files, tests/content-lifecycle.test.ts.
  Acceptance:
  - On a fixture with `<html translate="no">`, Translate leaves the page unchanged, and the popup shows the opt-out notice and no "Show original".
  - "Translate anyway" translates the body, and a `translate="no"` span inside it is still held.
  - The choice isn't stored: a reload and a second Translate show the notice again.
  Complexity: M

- [ ] P2 — G-65 — Detect each long block's language when the page declares none
  Why: `translateByLanguage` in src/content/content.ts groups units only by a declared `lang`, so every undeclared block goes through the page's model. Examples: English quotes on a Spanish forum, a German review on an English page, English ads around a foreign article. Those blocks come back as nonsense, the same failure that grouping by `lang` already fixed for blocks that declare one.
  Evidence: Bugzilla 1952764, "Consider translating pages with multiple source languages" (NEW). Hacker News item 48985260 (2026-07-20) names Chrome's detection on mixed-language pages as part of why one reader stays on Chrome. Code read: `translateByLanguage`, and `background.ts` `detectLanguage`, which already runs CLD2 through `i18n.detectLanguage` for the page sample.
  Touches: src/content/content.ts (`translateByLanguage`: send undeclared blocks above a length floor to the detector and group them by a confident result), src/background/background.ts (`detectLanguage`: accept a batch of samples), tests.
  Acceptance: on a fixture declared `es` that holds three undeclared English paragraphs of 200+ letters:
  - With target English, the English paragraphs are skipped.
  - With target German, they are translated through an installed en→de route, and left alone when none is installed.
  - Short blocks stay with the page language.
  - The Spanish blocks are translated as before.
  Complexity: M

- [ ] P2 — G-73 — Chrome Web Store and Edge Add-ons listing (waits on the owner's yes)
  Why: Glossa installs only as an unpacked ZIP. The README itself says Chromium refuses a self-signed CRX downloaded from the web, so there's no permanent, auto-updating install on Chrome, Edge or Brave. v0.4.0 has 19 Chrome ZIP and 9 CRX downloads (2026-12-24). Every pick in the 2026 translation roundups is a store install, and the one private, offline pick they name, Linguist, made Google its default and added telemetry in v7.1.0.
  Recommend: publish to both stores as public listings under the existing Chrome Web Store publisher account, because it's the only route to updates for Chromium users and the README already has a section written for store reviewers. Risk: review questions about the model downloads, which that section answers (models are data, hash-checked against Mozilla's catalog). Fallback if the answer is no: keep the ZIP and say in the README why there's no store version.
  Evidence: README "Install" and "For store reviewers" sections; release asset counts from the GitHub API on 2026-12-24; browsers.to's 2026 translation roundup; Linguist v7.1.0 release notes.
  Touches: release assets (the existing Chrome ZIP), store listing text and screenshots (docs/screenshots already exist), README install section, a privacy-policy page the stores ask for (README "What is sent" covers the content).
  Acceptance: both listings are live, a store install translates the es fixture, and the README links them.
  Complexity: S

### P3

- [ ] P3 — G-66 — Language names in the interface language
  Why: the interface ships in de, en, es, fr, ja and zh_CN, but every language name comes from the English table in src/shared/languages.ts. A German reader picks "Japanese" from a German menu. The table's header comment rejects `Intl.DisplayNames` because it is inconsistent for script-tagged codes. That reason covers `zh-Hans` and `zh-Hant`, not the other 57 catalog codes.
  Evidence: the header comment and `languageName` in src/shared/languages.ts; its call sites in src/options/options.ts, src/popup/popup.ts and the context-menu title in src/background/background.ts; the six `_locales` folders.
  Touches: src/shared/languages.ts (`languageName`: `Intl.DisplayNames` in the UI language for codes without a script subtag; the static table for `zh-Hans`, `zh-Hant` and as the fallback), tests, tests/smoke/i18n.smoke.mjs.
  Acceptance:
  - With the browser UI in German, the options and popup lists show German names.
  - `zh-Hans` and `zh-Hant` keep their fixed names.
  - With the UI in English the names match today's table.
  - The i18n smoke passes.
  Complexity: S

- [ ] P3 — G-74 — SECURITY.md and CONTRIBUTING.md
  Why: two outside contributors have sent PRs (#2, #4) and #5's reporter debugged the content script with breakpoints, but the repository tracks no SECURITY, CONTRIBUTING or `.github` file. A reporter of a renderer escape (the G-61 class of bug) has no private channel, so it would land as a public issue.
  Evidence: `git ls-files` at HEAD `6eef4b7` (no SECURITY.md, CONTRIBUTING.md or `.github/`); PR #2 and PR #4 by the same outside contributor.
  Touches: SECURITY.md (report through GitHub's private vulnerability reporting, turned on for the repository), CONTRIBUTING.md (`npm run verify`, the smoke commands, the firewall note from the README, one change per PR), README (one line linking both).
  Acceptance: both files are on main, GitHub shows "Report a vulnerability" on the Security tab, and the README links them.
  Complexity: S

- [ ] P3 — G-67 — Chrome engine: split a block that exceeds Chrome's input quota
  Why: a block longer than Chrome's per-call quota comes back untranslated with a "too long" notice: `describeFailure` in src/engine/chrome-translator.ts maps `QuotaExceededError` to `CHROME_TOO_LONG`. So the long paragraphs a reader most wants translated are the ones left in the source language. Chrome's documentation says to call `measureInputUsage()` first and split long input.
  Evidence: Chrome Translator API documentation (updated 2026-12-02); `translate` in chrome-translator.ts (`Promise.allSettled`, with the first failure becoming the notice); src/shared/translator.d.ts declares no `measureInputUsage`.
  Touches: src/engine/chrome-translator.ts (measure, split at sentence ends that fall outside inline elements, translate the parts, join them), src/shared/translator.d.ts, tests/chrome-engine.test.ts.
  Acceptance:
  - With a stubbed Translator whose quota is 200 units, a 600-unit block with inline tags comes back fully translated as one fragment with its tags intact.
  - The "too long" notice appears only for a single sentence that is itself over the quota.
  Complexity: M

- [ ] P3 — G-68 — Copy a translation report
  Why: diagnosing #5 took the reporter a DevTools breakpoint in the content script to compare what was sent with what came back. A control that copies that comparison lets any reader attach the evidence to an issue. It keeps the "nothing leaves the device" promise, because the reader pastes it themselves.
  Evidence: #5 ("I placed a breakpoint just before `controller.renderer.apply(...)`"). A grep of src for `clipboard`, `diagnos`, `copy report` and `bug report` found no such surface (2026-12-24).
  Touches: src/content/content.ts (keep the last units' sent and received HTML in memory per tab, cleared on navigation), src/popup (a "Copy report" control and a toast), the six `_locales` message files.
  Acceptance: after translating the es fixture, one click in the popup puts a text block on the clipboard and a toast says so. The block holds the Glossa version, browser, engine, route, display mode, and the HTML sent and received for the last 20 units. Nothing is written to storage and no request is made.
  Complexity: M

- [ ] P3 — G-69 — Bilingual YouTube captions
  Why: both open-source competitors already translate video subtitles (kiss-translator on YouTube since v2.0.0, 2025-10-14) and extended it this quarter. Immersive Translate's request for more video sites has been open since 2023. Captions are also text a reader cannot select and translate by hand.
  Evidence: immersive-translate #1179 (open since 2023-12-04, 18 thumbs-up); read-frog v1.58.0 (2026-11-05, Bilibili subtitles); kiss-translator v2.2.10 (2026-12-19, YouTube subtitle sentence splitting).
  Touches: src/content (a caption source for YouTube's caption container that joins lines into sentences before translating), src/options (on/off), tests/smoke.
  Acceptance:
  - First, record what Glossa's mutation observer does today on a captioned YouTube video.
  - Then, with the option on, each caption line shows its translation beneath it before the next line replaces it.
  - Turning the option off leaves YouTube's own captions untouched.
  Complexity: L

### Notes on existing items

- G-58: PR #4 (open, mergeable, 2026-12-18) does exactly this. Its lockfile also lifts `ws` to 8.23.2, past GHSA-37g9-w4hg-h9qr (high, published 2026-12-01, which G-58 does not name). happy-dom 21.0.0 disables CSS and iframe loading by default. No unit test references `frame.html` or a stylesheet (grep 2026-12-24), so that change should not bite; running the suite on the PR confirms it.
- G-56: the 2026-12-24 census (registry generated 2026-12-24T00:44Z) still lacks az→en 3.1. The other six registry misses are older versions whose newer version is present.
- G-59: Chrome's documentation, updated 2026-12-02, confirms both behaviours the existing pack claim (`ChromeEngine.claimPack`, G-10) is built around: `NotAllowedError` without user activation, and every pair reported "downloadable" until a site creates a translator for it. Chrome stable 159.0.8154.113 (2026-12-17) is the version to re-run the smoke on, and 160 has been in early stable since 2026-12-09 (160.0.8195.19), with no Translator change in its release notes.
- G-12: add the citations fixture from G-60 and an HTML-comment case from G-64. Google Maps icon glyphs replaced with invented words (Bugzilla 2094646, moved to mozilla/translations#1489 as a ro→en model problem) supports the uncommitted icon-font hold, but its selector misses Maps: Maps' page CSS defines `.google-symbols { font-family: 'Google Symbols' }` (fetched 2026-12-24), and `NON_TEXT_SELECTOR` matches only `[class*="material-icons"], [class*="material-symbols"]`. Add `.google-symbols` and a fixture span using it.
- G-16: read-frog v1.64.0 (2026-12-01) put an "Open in Read Frog" button over Chrome's and Edge's PDF viewer, a smaller first step than translating inside the viewer. kiss-translator v2.2.0 (2026-11-09) translates PDF and EPUB files.
- G-17: read-frog #1169 (Firefox for Android support) has 6 thumbs-up and 23 comments, and TranslateLocally for the Browser has had the same request open since 2022 (#63).