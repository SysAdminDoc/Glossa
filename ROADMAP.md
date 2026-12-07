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
