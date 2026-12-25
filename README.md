<p align="center">
  <img src="src/extension/icons/icon-256.png" width="96" height="96" alt="Glossa icon" />
</p>

<h1 align="center">Glossa</h1>

<p align="center">Translate web pages on your own device. Nothing is uploaded, and there's no account to make.</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-0.5.0-7c6cf2" />
  <img alt="License" src="https://img.shields.io/badge/license-MIT-a6e3a1" />
  <img alt="Platform" src="https://img.shields.io/badge/platform-Chrome%20%7C%20Firefox-89b4fa" />
  <img alt="Engine" src="https://img.shields.io/badge/engine-Bergamot%20(MPL--2.0)-f9e2af" />
</p>

<p align="center">
  <a href="https://ko-fi.com/X8K126YVER">
    <img height="42" src="https://storage.ko-fi.com/cdn/kofi2.png?v=3" alt="Buy me a coffee on Ko-fi" />
  </a>
</p>

<p align="center">
  <sub><em>If this project helps you, a coffee helps me keep working on it.</em></sub>
</p>

Glossa is a browser extension that translates pages without sending the text anywhere. It runs the same neural translation engine that Firefox uses for its built-in translator, compiled to WebAssembly, inside your browser.

## Why another translator

Every popular translator extension, including the ones marketed on privacy, ships with a cloud engine as the default. The one that leads the market keeps its source closed and had a public data leak in 2025. Browser built-in translators are convenient but you're trusting the vendor's word about what gets uploaded.

Glossa has no cloud engine in its code at all, so there's nothing to opt out of. The extension holds no permission to read websites when you install it. It touches a page when you ask, or, once you give it one click to read all sites, when a page in a language you don't read opens. The only hosts it can ever contact are the three Mozilla-operated locations that serve the language models, or a mirror of them that you run yourself. On Chrome you can go further and switch to Chrome's own on-device translator, and then translating a page makes no request at all.

<p align="center">
  <img src="docs/screenshots/page-bilingual.png" width="720" alt="A Spanish page with English translations shown under each block" />
</p>
<p align="center">
  <img src="docs/screenshots/popup-before.png" width="300" alt="The popup before translating, showing the download size" />
  <img src="docs/screenshots/popup-after.png" width="300" alt="The popup after translating" />
</p>
<p align="center">
  <img src="docs/screenshots/popup-light.png" width="300" alt="The popup in the light theme" />
</p>

## What it does

- Translates a whole page, keeping the original in place and showing the translation under each block. A replace mode is one click away, with the original as a hover tooltip.
- Detects the page language locally. You can override it.
- Keeps inline links and formatting inside sentences, and leaves code, brand names marked `translate="no"` and form fields alone. Web addresses, email addresses, reference numbers and footnote markers like Wikipedia's `[1]` come back exactly as they went in.
- Respects a page that asks not to be translated at all, and tells you so. A "Translate anyway" button does it for that one visit, still leaving alone the parts the page marked inside.
- Follows content that arrives later, so infinite scroll and single-page apps get translated too. It notices revealed panels, text the page rewrites in place, shadow roots (closed ones too), and frames from the same site.
- Handles a page written in more than one language. A quoted paragraph that declares its own `lang` is translated with that language's model, or left alone if you do not have it. Long paragraphs that declare nothing get their language checked one by one, so English posts on a Spanish forum don't go through the Spanish model.
- Translates the article first. On a page with a clear main text, like a news story or a Wikipedia article, its paragraphs go to the engine before the menus and sidebars around it, even the ones already on screen. Only the order changes, and a switch in Settings turns it off.
- Restores the original page without a reload.
- Copies a translation report from the popup when something comes out wrong. It holds the last 20 blocks as they went to the engine and as they came back, plus your browser and setup, ready to paste into an issue. It goes nowhere unless you paste it.
- Translates PDFs in its own reader. No extension can get inside the browser's PDF viewer, so on a PDF tab the popup offers to open the file in Glossa's reader instead. It pulls the text out with pdf.js, puts the lines back into paragraphs and shows each translation under its paragraph. Scanned PDFs with no text layer need OCR first, and a PDF saved on your computer only opens if the browser lets Glossa read local files.
- Translates a selection from the context menu, and translates what you have typed into a text box from the same menu.
- Per-site rules. Turn Glossa off for a host and it will not even look at its pages. List the languages you read and those pages are never offered.
- Translates by itself. With automatic translation on (the default), any page in a language you don't read translates as it loads, with no button to press, on any site you haven't turned Glossa off for. It needs to read pages to tell their language, so the popup asks once for access to all sites, and "No thanks" turns it off. It only acts when it's sure of the language and a model covers it. With it off you can still list languages that always translate.
- A glossary on the options page. Put a product name or a term of art on a line and it's never translated. Write `term = translation` and every page, tooltip and selection uses your translation instead of the engine's.
- Downloads each language model once (roughly 20 to 45 MB per direction), verifies it against Mozilla's published hashes, and keeps it on disk. You see the size before anything downloads and can delete models from the options page.
- Can use Chrome's built-in translator instead (Chrome 138 or newer, on a desktop with 22 GB of free disk). It runs on your device too. Chrome fetches its language packs from Google the first time you click Translate for a pair, and Glossa sends nothing to Mozilla while it's selected. Bergamot stays the default, and Firefox doesn't offer the choice.
- Can send pages to a [LibreTranslate](https://github.com/LibreTranslate/LibreTranslate) server you run, in either browser. Put its address (and an API key, if it wants one) under Translation engine. This is the one setup where page text leaves your device, so the popup names the server while it's selected. The address has to be https, or http on the same computer.

Glossa's own interface follows your browser's language. English, Spanish, German, French, Japanese and Chinese are included, and anything else falls back to English. Language names in the menus come in the same language, so a German interface lists "Japanisch", not "Japanese".

Coverage follows Firefox's catalog, about 60 languages that all pivot through English, so a Spanish to French translation runs two models.

## Install

Glossa is not in any store yet. Load it unpacked from a release ZIP or from a local build. Every release asset ships a `.sha256` sidecar, so you can check a download before you trust it.

**Chrome, Edge, Brave, and other Chromium browsers** (Chrome 116 or newer)

1. Download `glossa-chrome-vX.Y.Z.zip` from the [releases page](https://github.com/SysAdminDoc/Glossa/releases) and extract it to a folder you will keep. The browser loads the extension from that folder on every start.
2. Open `chrome://extensions`, turn on Developer mode, click Load unpacked, and pick the folder.

A `.crx` is attached as well, for anyone who would rather keep one file. Chromium refuses to install a self-signed CRX downloaded from the web, so the ZIP is the path that works.

**Firefox** (Firefox 142 or newer)

1. Download `glossa-firefox-vX.Y.Z.zip`.
2. Open `about:debugging#/runtime/this-firefox`, click Load Temporary Add-on, and choose the ZIP. Temporary add-ons are removed when Firefox closes. A signed build for permanent installs is on the roadmap.
3. Open the Glossa popup. Firefox treats host permissions as optional and a temporary add-on starts with none at all, so the popup shows an "Allow model downloads" button the first time. One click and downloads work, with no reload.

## What to expect

Glossa is slower than Firefox's own built-in translator on the same machine, and it always will be. Firefox runs the engine's matrix multiplication through `WebAssembly.mozIntGemm`, which is only available to privileged browser code, and it can use threads. An extension gets neither, so Glossa runs a single-threaded SIMD build. Expect a long article to take a few seconds rather than under one.

The models are Mozilla's. On Mozilla's own test set they score about 3 COMET22 points below Google Translate on average across the 113 released models (September 2026), and come out ahead on one, English to Urdu. Most pairs are close enough that you won't care. The furthest behind, at 4.5 to 5.5 points, are Malayalam, Kannada, Telugu, Tamil, Lithuanian and Bengali into English, and English into Azerbaijani, Persian, Latvian, Korean and Thai. Before a language downloads, the popup and the settings page say whether its quality is standard or lower, with both scores in the tooltip. Mozilla publishes the numbers at [mozilla.github.io/translations/final-evals](https://mozilla.github.io/translations/final-evals/), and `node tools/quality-reference.mjs` refreshes the Google figures Glossa compares against.

Each language model takes about 140 MB once it's loaded, most of it working space for the engine. On the Spanish test page the engine's memory reached 196 MB with one language loaded, 349 MB with two (a translation through English, Spanish to French say, needs both) and 364 MB with three, the most Glossa keeps at once. Routes through English share the English model, and everything goes back 15 seconds after the last translation. On Chrome you can keep languages loaded longer in the settings, which saves reloading them as you move between pages. `npm run smoke:memory` measures this.

The engine needs WebAssembly SIMD, which means any x86 CPU with SSE4.1 (Intel from 2008, AMD from 2011) or a 64-bit ARM machine. It never shipped for 32-bit ARM, so old Android phones cannot run it.

## Build from source

You need Node 24 or newer, plus Python 3 with Pillow if you regenerate the icons.

```bash
npm install
npm run engine:fetch    # downloads the 5 MB Bergamot WASM binary and verifies both hashes
npm run build           # writes dist/chrome, dist/firefox, and one ZIP per target
```

`npm run verify` runs the typecheck, lint, unit tests, and build. `npm run smoke` builds a test variant with a loopback host permission and runs the headless Chromium test, which downloads the Spanish to English model and translates a fixture page through the real popup. `npm run smoke:firefox` does the same in the system Firefox through Selenium (`pip install selenium`, and geckodriver is fetched automatically). `npm run screenshots` refreshes the images above the same way. If your firewall blocks outbound traffic per binary, point the smoke at a Chromium build it does allow with `GLOSSA_CHROMIUM_PATH`.

`npm run smoke:chrome-engine` needs Chrome itself (138 or newer), because Chromium builds don't ship the built-in translator. Chrome ignores `--load-extension`, so the test loads the build over the DevTools protocol, switches the engine, downloads a pack from a real click in the popup, and fails if any request reaches a Mozilla host.

`npm run smoke:mirror` builds a small Spanish to English mirror under `.tmp/mirror` the first time, serves it from the loopback server, and translates the fixture through it. It fails if any request reaches a Mozilla or Google host, and also if the mirror's own files are missing from what the extension fetched.

`npm run smoke:layout` translates every page in `tests/fixtures/layout/` in both display modes and restores it in between. Each page copies a layout some translator has broken: a Wikipedia infobox and citations, MathJax, icon fonts, a Mastodon post, a card grid, `<ruby>` and a few more. Data attributes on the page say what must not move or change, and no page may gain a horizontal scrollbar.

`npm run verify:release` runs everything, which is the checks above, every browser smoke and the axe pass. `GLOSSA_SMOKE_PIVOT=1` adds a Spanish to French run, which goes through English and downloads a second model. `npm run smoke:a11y` runs axe against the popup, the options page and a translated page, and fails on any violation.

`npm run bump 0.3.0` moves every version string and dates the changelog heading. `npm run release` builds the artifacts with their SHA-256 sidecars and a CRX. `npm run release:publish` also tags the commit and creates the GitHub release. The CRX signing key is generated into a gitignored `glossa.pem` on first use, and keeping that file is what keeps the extension id stable.

## For store reviewers

**Single purpose.** Glossa translates the text of a web page into another language, on the user's own machine. It does nothing else.

**Why each permission is there.**

- `activeTab` and `scripting` put the content script into the tab the user invokes Glossa on, and only then. No content script is declared for any site.
- `storage` and `unlimitedStorage` hold the settings and the language models, which are tens of megabytes each and live in the browser's Cache storage.
- `contextMenus` adds the "Translate this page" and "Translate selection" entries.
- `offscreen` (Chrome only) is there because the translation engine is a WebAssembly module in a Web Worker, and a service worker cannot keep one alive. Firefox's background page hosts it directly and the Firefox package contains no offscreen code at all.
- Three host permissions, all Mozilla-operated. `firefox.settings.services.mozilla.com` serves the model catalog, and `firefox-settings-attachments.cdn.mozilla.net` and Mozilla's model bucket on `storage.googleapis.com` serve the model files.
- `<all_urls>` is optional and never requested at install. It is asked for, from a click, only when a user adds an "always translate" rule for a site, and only for that site, or when they point Glossa at their own model mirror, and only for that host. The one request for every site comes when a user turns on automatic translation from the popup or the options page, or adds a language to always translate. Telling a page's language means reading it, so neither can work with less, and the popup and the options page both say so next to the button.

**About the model files.** The engine is a WebAssembly binary inside the package and is never fetched at runtime. Only data is fetched, the language model files Mozilla publishes for its own translator. Each file is checked against the SHA-256 hash in Mozilla's catalog before it is used, whichever of the two sources served it, and nothing is fetched until a user asks for a language.

**What is sent.** Nothing but those model requests. Page text is translated in a Web Worker inside the extension and never leaves the machine. There is no analytics, no telemetry, no account, no remote configuration and no error reporting. With the optional Chrome engine selected, translation goes through the browser's own on-device Translator API instead, and the extension makes no model requests at all.

**Rebuilding the package.** Every release carries `glossa-source-vX.Y.Z.zip` with the full source, the lockfile, and a `BUILDING.txt` naming the exact steps and the engine hashes. The packages are byte-reproducible. Running `npm ci --ignore-scripts && npm rebuild esbuild && npm run engine:fetch && npm run build` produces ZIPs whose SHA-256 matches the published ones exactly, and `npm run verify:source` checks that by unpacking the archive and doing it.

## How it works

```
page  ──(activeTab click)──▶  content script
                                 │  block-level segments, inline tags kept
                                 ▼
                            background
                                 │
              Chrome: offscreen document   Firefox: background page
                                 │
                        Web Worker running Bergamot (WASM, SIMD, single thread)
                                 │  models from Cache storage
                                 │  (or Chrome's own Translator, if you picked it)
                                 ▼
                       translated HTML fragments back into the page
```

The engine binary ships inside the package. Models are data. The catalog at `firefox.settings.services.mozilla.com` says which files a pair needs and publishes a SHA-256 hash for each. The bytes then come from one of two Mozilla-operated sources that hold identical files. One is the Remote Settings CDN at `firefox-settings-attachments.cdn.mozilla.net`, and the other is Mozilla's model registry bucket on Google Cloud Storage. The CDN answers 406 to any browser whose user agent says "Chrome", so Chromium browsers end up on the bucket after one refused request. Every file is verified against the catalog hash before it is stored, whichever source served it. All three locations are listed in the manifest and nothing else is.

## Privacy

- Translation happens in a Web Worker inside the extension. No page text is sent anywhere, unless you point Glossa at a LibreTranslate server of your own (see below).
- The extension has no host permission for websites. It injects its script only into the tab you invoke it on.
- Network access is limited to three Mozilla-operated locations, and only for model downloads. You can verify this in the manifest and in the browser's network log. On Chromium browsers the model bytes come from a Mozilla bucket hosted on Google Cloud Storage, so Google's edge sees a download of a static file for a language pair. If you'd rather avoid even that, run your own mirror (next section).
- With Chrome's built-in translator selected, Glossa itself fetches nothing to translate a page. Chrome downloads its language packs through its own component updater, so that traffic is between you and Google, the same as for any site that uses the API.
- With your own LibreTranslate server selected, the text of the blocks being translated goes to that server and to nothing else. Glossa asks for permission to reach that one host when you save it, and the popup and the options page both say where the text is going.
- No analytics, no crash reporting, no account, no update checks beyond what the browser does for any extension.

## Running your own model mirror

Glossa can take its catalog and model files from a server you control instead of Mozilla's. Build the mirror from a checkout or from the source archive:

```bash
node tools/mirror-models.mjs --out ./glossa-mirror --pairs es:en,en:es
node tools/mirror-models.mjs --out ./glossa-mirror --all      # every pair, several GB
```

The tool downloads each file from Mozilla once, checks it against the hashes in Mozilla's catalog, and writes a `records.json` that lists only what you mirrored. A pair that goes through English (`es:fr`) pulls in both halves. Run it again later and it skips every file that's already there and correct.

Serve the directory over HTTPS with any static file server. Then paste its address into Glossa's options, under Language models, and click Use this mirror. The browser asks you once for permission to reach that host. From then on the catalog and every model download come from your mirror, and nothing goes to Mozilla or Google. The server needs no CORS headers, since an extension's requests to a host it has permission for aren't subject to CORS.

The mirror's catalog becomes the authority for the hashes. A mirror someone else runs could serve models that match its own catalog, so only use one you trust.

## Security

If you find a way for a page to run script through Glossa's translated output, or for a model to get past the hash check, please report it privately with [Report a vulnerability](https://github.com/SysAdminDoc/Glossa/security/advisories/new) on the Security tab instead of opening an issue. The report stays private until a fix is out.

## Contributing

Pull requests are welcome. Keep each one to a single change and run `npm run verify` before sending it. For anything that touches the popup, the content script or the engine, `npm run smoke` is worth a run too, and [Build from source](#build-from-source) covers the firewall setting it may need.

## Licenses

Glossa is MIT. The Bergamot engine (`bergamot-translator.js` and `bergamot-translator.wasm`) and the language models are Mozilla Public License 2.0, and the license text ships in every build as `LICENSE.bergamot.txt`. See [vendor/bergamot/README.md](vendor/bergamot/README.md) for how the engine is pinned and updated. The PDF reader uses Mozilla's [pdf.js](https://github.com/mozilla/pdf.js) (Apache License 2.0), whose license ships as `LICENSE.pdfjs.txt` next to its worker and CMap files.

## Acknowledgements

The engine and models come from Mozilla's [translations](https://github.com/mozilla/translations) project, which grew out of the EU-funded Bergamot project at the University of Edinburgh and partners. Glossa would not exist without that work. Reading PDFs is pdf.js's work, by Mozilla and its contributors.
