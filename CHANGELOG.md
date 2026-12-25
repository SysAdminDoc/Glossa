# Changelog

All notable changes to Glossa are recorded here. Dates are ISO (YYYY-MM-DD).

## [0.5.0] - 2026-12-24

### Added
- The article is translated first. On a page with a clear main text, its paragraphs go to the engine before the navigation, menus and sidebars around it, so what you came to read changes language first. Glossa picks the smallest part of the page that holds most of its paragraph prose and ignores link lists. The rest of the page still gets translated, just after the article, and "Translate the article first" in Settings turns it off.
- Pages translate themselves. Automatic translation is on by default. Any page in a language you don't read is translated as it loads, with no button to press, on every site without a "Never" rule. Glossa has to read a page to tell its language, so the popup asks once for access to all sites ("Translate pages automatically"), and "No thanks" switches it off. It only acts when it's sure of the language and a model covers it. The switch is also under Automatic translation in Settings, next to the languages you can still have always translated with it off.
- PDFs can be translated in Glossa's own reader. On a tab showing a PDF, the popup's button opens the file in a reader next to it, which pulls out the text with Mozilla's pdf.js, rebuilds the paragraphs (headings kept apart, words hyphenated across lines joined back) and shows each translation under its paragraph. Thanks to the pdf.js project, Apache License 2.0.
- A LibreTranslate server you run can be the translation engine, in Chrome and Firefox. Enter its address and an optional API key under Translation engine. Glossa checks that it answers before switching, lists the languages it offers, and sends each batch of blocks in one request. Since page text leaves the device in this setup, the popup and the options page name the server while it's selected. The address must be https, or http on the same computer.
- A "Copy report" link in the popup, shown once a page is translated or a translation went wrong. It puts the last 20 blocks on the clipboard as they were sent and as they came back, with the Glossa version, browser, engine, languages and display mode, so a bad translation can be shown in an issue without opening DevTools. Nothing is stored or sent.
- When a page asks not to be translated at all (`translate="no"` or `notranslate` on the whole page), the popup now says so and offers "Translate anyway" for that one visit. Parts the page marked inside still stay as they are. Before, Translate did nothing and the popup offered "Show original" for a page that never changed.
- A page in one language that quotes long passages in another, like English posts on a Spanish forum, gets each passage checked on its own. A passage already in your language is left as it is, and one in a third language goes through its own model when you have it installed. Before, everything went through the page's model and came back as nonsense. Short lines still follow the page.

### Security
- A translation can only bring back the markup that went out with it. The page's own tags come back with exactly the attributes they had. Anything the engine makes up, like a new tag or a changed link, is dropped and only its text is kept. Both engines' answers go through this, which matters most for Chrome's built-in translator, since its model can write markup of its own.

### Changed
- Long pages start showing their translation much sooner. With the engine already loaded, the first paragraph on screen now appears in about 0.15 s instead of 1.8 s, because the first requests are small and only later ones carry a full 24 blocks. The whole page takes about as long as before.
- Language names now follow the interface language. A Spanish or German interface lists "Alemán" or "Japanisch" instead of the English names, while an English interface keeps the names it always had.

### Fixed
- A web address that ends inside bold text or a link that also holds other words (`https://example.<b>com and our store</b>`) now stays whole. Before, only its start was kept as is and the end went to the engine with the prose, which could turn it into a translated word. Now the tag is split at the end of the address, so the words beside it still get translated, and "Show original" puts the page's tag back exactly as it was.
- With Chrome's built-in translator, a paragraph Chrome turns down as too long is now cut at sentence ends and translated in parts, instead of being left in the original language. The "too long" notice is kept for a single sentence Chrome won't take.
- Filipino and Uyghur show up by name everywhere languages are listed. Mozilla added both in October, but Glossa showed their bare codes and left them out of the settings lists. Uyghur translations now run right to left, and a page tagged `fil` is recognized as Filipino.
- HTML comments in a paragraph, like the notes Wikipedia editors leave beside citations, no longer go to the engine. It had to carry them around the words it was reordering, which could knock nearby links and formatting out of place. The page keeps its comments, and "Show original" puts them back where they were.
- Wikipedia citations like `[8]` stay as they are now. Translated prose used to end up inside the little superscripts, which don't wrap, so articles got big blank gaps and scrolled sideways. A citation also came back twice now and then. Footnote markers (MediaWiki's, and anything marked as a footnote reference) are kept whole, show up once, and sit right against their sentence the way the page had them. Reported by [fractal39](https://github.com/fractal39) in [#5](https://github.com/SysAdminDoc/Glossa/issues/5), whose workaround showed the way.
- Inline code and other text Glossa keeps as written no longer gets a space pushed in next to it where the page had none.
- The engine version Glossa ships has a known flaw in Mozilla's translator. A language loaded after the engine has already translated something can make it crash or chop sentences into pieces. Glossa now starts the engine fresh when that would happen, and takes back the languages it had loaded, so switching back costs nothing. It adds about a third of a second when a new language comes in, and the engine's memory with three languages loaded went down from 406 MB to 364 MB.
- IBANs, card numbers and phone numbers written with a leading `+` are kept exactly as written, each in one piece. Before, an IBAN went out in 4-digit chunks with its country code and check digits translated as words, and `+34 912 345 678` or an IBAN with no spaces wasn't protected at all. An IBAN has to pass its check digits and a card number its checksum, so a number that only looks like one isn't treated as one.
- Math (MathJax, KaTeX and MathML) and icon fonts, Google Maps' glyphs included, are left alone. The engine used to rewrite formulas (`b²` came back as `b2`) and translate an icon's name into a different word, which leaves no icon at all.
- A page that marks itself as not to be translated but hands parts of itself back with `translate="yes"` now gets those parts translated. Mastodon does this, marking the whole app and then every post.
- On Chrome and Edge, models come from Mozilla's model bucket, whose list can trail the catalog by weeks. A language whose newest model isn't listed there yet now downloads the newest version that is. When there's none, the popup says Mozilla hasn't published that model for this browser yet and points to a model mirror as the way around it. Azerbaijani to English is the one language this affects today.
- Sentences with inline code or a glossary term you keep as written read better. The engine used to translate them as if the term weren't there, so "The `config.yaml` file stores the server settings" came out in German as "Die config.yaml Datei speichert…". It now reads the term in place and writes "Die Datei config.yaml speichert…". If it rewrites or moves the term, that one sentence is translated the old way, so code never comes back doubled or missing.
- With Chrome's built-in translator, a language pack Chrome never delivers no longer leaves the page waiting forever. After three minutes without progress, or as soon as Chrome refuses the download, the popup says so and its button tries again.
- The popup keeps telling you how the translation went. Right after a click, and whenever you opened it again on a translated page, the error or the count of translated blocks was replaced at once by the language pair's "ready" line, so a failed page looked like nothing had happened.
- The popup no longer says a page is done while part of it is still being translated. On a page with frames, a small frame could finish first, and the popup then showed "Show original" with a count of only the blocks done so far. It keeps saying "Translating…" until every part of the page is finished.
- When the translation engine crashes on a piece of text, Glossa now throws that copy of the engine away and tries the text once more on a fresh one. Before, the broken engine kept getting the rest of the page until it went idle.

## [0.4.0] - 2026-12-07

### Added
- A glossary, under its own heading on the options page. A name or term on a line by itself comes through every translation exactly as written, and `term = translation` makes Glossa use your translation every time. It covers pages, tooltips, image descriptions, selections and text you translate in a text box, with either engine. Terms match with their exact capitals and as whole words, except in Chinese, Japanese, Thai and other languages written without spaces.
- Before a language downloads, the popup says whether its quality is standard or lower, with Mozilla's score for that exact model and Google Translate's on the same test in the tooltip. About ten pairs read as lower today, the ones that trail Google by 4.5 points or more. The settings page says the same when you pick a pair to download.
- Languages to always translate, on the options page. Add Spanish and every Spanish page is translated as it loads, on any site without a "Never" rule, and only when Glossa is sure of the language. Telling a page's language means reading it, so adding one asks for access to all sites. Asked for by [arogl](https://github.com/arogl) in [#3](https://github.com/SysAdminDoc/Glossa/issues/3).
- On Chrome, a setting for how long the engine keeps languages in memory after the last translation. It stays at 15 seconds unless you raise it, up to 15 minutes if you move between pages a lot. Firefox decides that itself, so it doesn't show the setting.
- You can run your own model mirror. `tools/mirror-models.mjs` copies the catalog and the model files for the pairs you pick and checks every hash on the way. A new setting under Language models points Glossa at it. With a mirror set, nothing goes to Mozilla or Google, not even the catalog request.
- On Chrome 138 and later you can switch the engine to Chrome's own built-in translator in the settings. It also runs on your device and gets its language packs from Google through Chrome's updater. While it's selected, translating a page sends nothing to Mozilla. The first page in a new language downloads the pack when you click Translate in the popup. After that, "always" sites and the context menu work without it. Bergamot stays the default, and Firefox doesn't show the choice at all.
- The part of the page you're looking at is translated first, and it keeps up as you scroll, so what comes into view moves to the front of the queue. A tab in the background stops asking the engine for anything until you come back to it.
- Text inside a frame on the same site is translated too, exactly once, and the block count in the popup covers every frame. A page carrying fifty empty frames costs nothing extra (510 ms measured, against 3.2 s for a page with real text in it).
- Write in your language and send in theirs. Right-click inside a text box and Glossa translates what you've written, in place. The browser's own undo puts your text back.
- Glossa itself now comes in more languages. The popup, the options page and everything it puts on a page are translated into Spanish, German, French, Japanese and Chinese, and they follow the browser's own interface language. English is the fallback.
- Text outside the page's body is translated too. That covers the tab title, tooltips, image descriptions, placeholders, aria labels and the labels of a dropdown. A dropdown keeps submitting the value it submitted before, and everything goes back exactly as it was when you show the original.
- A light-theme screenshot in the README, since both themes ship.
- Every release now carries a source archive, and the packages are byte-reproducible from it. The same source and the same commands produce ZIPs with the same SHA-256 as the published ones, and `npm run verify:source` checks that by unpacking the archive and rebuilding.
- The README explains, for a store reviewer, what each permission is for, why the model files are data rather than remote code, and how to rebuild the package.

### Fixed
- Chinese downloads work on Chrome and Edge. Simplified and Traditional Chinese, in both directions, used to stop with "not available from Mozilla's model registry in this browser", and so did Bosnian, Croatian and Serbian into English. Mozilla's bucket files those models under other names than its catalog does (`zh`, `zh_hant`, `hbs`), so Glossa now finds each one by the hash of its model file. English to Simplified Chinese also takes its word list from an older training run, which is where the catalog's copy turned out to live. Every file is still checked against Mozilla's published hash before it's used. Reported by [pdchris77](https://github.com/pdchris77) in [#1](https://github.com/SysAdminDoc/Glossa/issues/1), where [arogl](https://github.com/arogl) tracked it down to the names in the bucket.
- Inline code no longer disappears from translations. Into Japanese, most `code` and `samp` elements came back empty and the sentence around them was cut in two (22 of 27 on a test page, none now). They're held the way `kbd` and `var` already were and put back from the page itself. Fixed by [fractal39](https://github.com/fractal39) in [#2](https://github.com/SysAdminDoc/Glossa/pull/2).
- A glossary term at the start or end of a tooltip, an image description, a selection or a text box is no longer dropped when translating into Japanese. The engine handed the term's placeholder back empty, and outside a page block there was nothing to refill it from.
- A model whose catalog entry words its conditions another way (two channels joined by "or", a platform together with a channel) is no longer skipped. Glossa reads the condition now, where it used to know only three exact spellings. A condition it can't read still means the model isn't offered.
- In "In place of the original" mode, a site that later edits part of a translated block (a message count it updates, a word it rewrites) no longer has that mix of translation and edit sent back to be translated as if it were the page's own language. Where the update landed in the site's own element, Show original brings the original back with the update in it. Anywhere else it leaves the block as the site made it and says how many it left.
- Warning text in the light theme is darker, so it's readable at the size the popup uses.
- Pages that keep hiding and showing large parts of themselves no longer make Glossa look over every tooltip and label in there again each time. It now asks the browser for just the ones still to translate, which on a 2,000-element test feed cut the work on a repeat pass by more than 40 times.
- Translating through English no longer loads the English model a second time. With Spanish pages translated into English, French and German in turn, the engine's memory peaked at 406 MB instead of 585 MB, and it now holds at most three models.
- Text inside closed shadow roots gets translated now. Plenty of sites build sidebars and comment boxes that way, some their whole design system, and the page itself can't see inside them, so Glossa used to skip them too.
- Closing the popup while a language downloads no longer loses track of it. Open the popup again and the progress bar is back where the download is, and when the page finishes, the popup says so without another click.
- With Chrome's translator, closing the popup before a new language pack finishes downloading no longer leaves the page untranslated. The download carries on, and the page is translated when the pack arrives.
- Show original puts a form field or a bold word back inside its label or link even when the engine left that label or link out of its answer. A translated tooltip on a paragraph the site rebuilt from the screen stays translated too.
- With Chrome's translator, a block it refuses shows as a note next to the count of translated blocks, where it used to read as an error on a page that's otherwise done. The count leaves that block out.
- A web address that shares a bold or link tag with other words no longer hides those words from the engine.
- Switching between your mirror and Mozilla while a download is running no longer hands the new request the other source's files.
- Soft hyphens, the invisible break points Wikipedia puts inside long words, no longer come back as garbage in the translation, and the spacing at the start and end of every block comes back exactly as the page had it. Japanese, Chinese and Korean text now gets a space between a full stop and an opening quote before it goes to the engine, the way Firefox prepares it, so the sentence splitter can find the break.
- Leaving a page while it's being translated stops the work there, so nothing more goes to the engine for a page you've left. Coming back to it with the browser's Back button checks the page language again instead of trusting the earlier visit's guess, and a translated page keeps up with its changes again.
- Each installed language remembers which engine it was installed for. When a future Glossa ships an engine that reads a new model format, languages installed for the old one download again instead of failing to load, and replacing a language's model no longer leaves the old files behind in storage.
- The settings page's last English leftovers follow your language now. Those were the "Saved" note, the download progress, the button that removes a language you read, and the hint under site rules. That hint also used to say "Always" needs access to every site, when it only asks for the one site you add.
- Some sites rebuild a paragraph from what's on screen after Glossa translated it in place. Show original brings back the page's own text there too now. Before, that paragraph stayed translated for good.
- Showing the original after "In place of the original" puts every form field back exactly where it was, and it still holds what you typed or ticked. A checkbox inside a label, or a field inside a button or a link, used to be left off the page, and a bold word inside a link had the same problem.
- With Chrome's translator selected, a block that's too long for it stays in its own language and the popup says why, instead of the rest of the page stopping there. The popup's count of translated blocks also leaves out blocks that weren't translated, and on Firefox a settings file that picked Chrome's translator no longer locks the popup.
- Switching from your mirror back to Mozilla no longer treats the mirror's model files as Mozilla's, and a download that's running when you change the mirror setting finishes from the source it started with.
- A web address, email address or reference number that the page wraps partly in bold, a span or a line-break hint now comes back exactly as it was. Before, only the part before the tag was protected, and the rest went to the engine as ordinary text.
- A model that got damaged on disk is downloaded again the next time it's needed, instead of stopping the engine with no explanation. Glossa also asks the browser, once, to keep its storage when space runs low, so the models aren't cleared along with ordinary site data.
- A form control inside a paragraph stays the page's own. Before, a text box, dropdown, search field or button in a translated paragraph was copied into the translation below it, as a second control that did nothing, and the words in a text box were sent to the engine even with "Never translate inside editable fields" on. The words around a control are still translated. A translation also no longer repeats any of the page's element ids.
- A tooltip or label the page changes after translation is translated again in its new wording, and so is the tab title when a single-page site moves to another route. Showing the original leaves the page's latest values alone.
- Pressing Escape while a selection or a text box is still being translated keeps the popover closed, and the text box untouched, when the answer arrives.
- The popover finds a spot clear of a tall selection, beside it if nothing fits above or below. The offer button never sits on top of the selection and disappears when the page scrolls.
- The source archive states its own file count correctly, marks non-ASCII file names as UTF-8, and `npm run verify:source` refuses an archive it can't fully read instead of reporting a false mismatch.
- A page that inserts plain text after the first pass no longer stops the translation of later changes. The attribute pass tripped over text nodes and took the whole update with it.
- Tooltips, image text and placeholders inside an editable region are left alone, like the text around them, so nothing Glossa writes can be saved into a document you're editing.
- A submit button keeps its value, so a form sends what it always sent. A dropdown option pins the value the browser would really have submitted, and suggestions in a `<datalist>` are no longer relabelled.
- The original text parked on a replaced block for hovering is never itself translated, and nothing inside Glossa's own output is fed back to the engine.
- Showing the original leaves a tooltip alone if the page has changed it since, puts back attributes on blocks the page re-rendered, and clears markers from elements the page copied after translation.
- Option group labels are translated, and so are tooltips inside open shadow roots.

## [0.3.0] - 2026-09-10

### Added
- The engine lets go of its models after fifteen seconds of quiet, and on Chrome the hidden document that hosts it closes too, so an idle browser is not holding a few hundred megabytes.
- A processor that cannot run the engine is reported plainly ("this computer's processor lacks the SIMD instructions the engine needs") before anything is downloaded, instead of failing with a stack trace.
- A translation whose engine dies mid page is retried once on a fresh engine rather than ending the page.
- Selecting text can offer a translation on the spot. The offer is a small button next to the selection, it takes no focus away from what you selected, and it only appears if you turn it on in the options page.
- The selection popover closes with Escape, keeps clear of the text it is explaining, has a close button big enough to hit, and stays outside the page's own editors so it can never be saved into a document you are writing.
- Accessibility: every translation says which language and direction it is in, the popup and options pages announce their status and progress to a screen reader, and both pass an axe check with no violations. In bilingual mode the added copy is kept out of the accessibility tree where it holds nothing focusable, so a screen reader does not read every block twice.
- Replace mode keeps the page's own links and buttons instead of rebuilding them, so anything the page had attached to them still works after a translation. Restoring puts each one's original text back.
- Model downloads survive a bad connection: a dropped transfer picks up where it stopped instead of starting the whole file again, and a download can be cancelled from the options page. Two pages asking for the same language share one download, and a download that would not fit is refused before it starts with the numbers to explain why.
- The options page can send downloads back to Mozilla's CDN after it has fallen back to the bucket.
- Language detection only looks at prose now. A page of numbers, dates or links is reported as undetectable and left alone instead of being guessed at, and a language you choose by hand is remembered for that site.
- A site with an "always" rule translates itself when you open it, with no click. Glossa asks for access to that site when you add the rule, and the rule stays inert until you allow it.

## [0.2.1] - 2026-09-10

### Added
- Firefox: when the model hosts are not allowed, the popup says so and offers a button that asks for them. Downloads work straight after, with no reload. This is what you see if you switch those hosts off in `about:addons`.

### Fixed
- The engine no longer shuts itself down in the middle of a translation. A first translation that spends more than fifteen seconds downloading and loading a model used to be killed by its own idle timer and left the extension unable to translate anything until the browser restarted.
- Pages in Japanese, Chinese, Korean, Hindi, Thai and Arabic are detected again. Measuring "enough text to judge" in letters made every one of those scripts look like an empty page, which fell back to whatever the page's own `lang` said and, on a page built from an English template, blocked translation entirely.
- A language chosen by hand no longer overrides a confident detection, so a host that serves several languages is not stuck on whichever one was chosen first, and picking "Detect automatically" clears the choice again.
- An "always" site rule uses the language chosen for that site.
- A site rule typed with a port or a non-ASCII name is stored the way the browser spells it, so it actually matches, and a rule that is waiting for site access says so in the table.
- The second engine crash on a page is recovered like the first instead of abandoning the rest of the page.
- The permission notice appeared in the popup for everyone, including people who had already allowed the model hosts. A stylesheet rule was overriding the attribute that hides it.

## [0.2.0] - 2026-09-10

### Added
- An option to offer Mozilla's prerelease language models (Azerbaijani, Belarusian, Bosnian, Norwegian, Nynorsk), off by default because Firefox ships them to its nightly channel only.

### Changed
- The Firefox build declares that it collects no data, which Mozilla requires of every new add-on submission, and its minimum Firefox version is now 142 (the release where that declaration is understood on both desktop and Android).
- The Firefox build no longer carries any Chrome-only code. The offscreen-document branch is cut at build time, so `web-ext lint` reports no errors, warnings or notices.

### Fixed
- Card grids and other link-wrapped blocks (`div > a > div`) are walked into instead of being sent to the engine as one unit, so bilingual mode no longer appends a second copy of every card.
- Content revealed after the first pass is picked up: the observer now watches text edits and the attributes that decide whether a block is translatable (`hidden`, `open`, `lang`, `translate`, `aria-hidden`), and re-checks the blocks an earlier pass skipped when a class or style changes.
- A block the page re-renders in place is translated again instead of keeping a stale translation forever, and the old translation goes with it.
- Writes to the page are no longer seen as page changes by the extension's own observer, so translated text is never fed back to the engine.
- Restore puts back a `lang` attribute the page set itself instead of deleting it.
- The engine is never handed its own output. Text it produced on the page is remembered for ten minutes, so a page that copies a finished translation into a new element does not get that text translated a second time.
- Web addresses, email addresses and long reference numbers inside a sentence come back exactly as they went in. The engine used to put a space inside a query string and translate the domain part of an address.
- The model catalog's own platform gates are respected. A desktop browser was picking the Android build of the Japanese, Korean, Chinese and Russian models, and prerelease models were offered as if they had shipped. Norwegian Nynorsk now has a display name instead of showing as `nn`.
- A block that declares its own language is translated with that language's model, or left alone when the model is not installed. An Arabic quotation on a Spanish page used to be pushed through the Spanish model and came back as nonsense.
- Every setting on the options page now changes what the extension does. A "never" rule keeps Glossa off that site entirely and says so in the popup, a page in a language you read is not offered, the editable-field skip is honoured, and the catalog refresh uses the interval you set.
- A protected run of text keeps its exact spacing. A version number like `v1.2.3` is no longer spaced out, and a url in brackets stays tight against them.
- One block's protected text no longer switches protection off for the next block, which happened whenever a block's only text sat inside `<code>`.
- A footnote or tooltip block nested inside a link no longer splits the sentence around it into fragments.
- A block the page re-renders gets its original language back, so it is offered for translation again instead of looking like it is already translated.
- When the engine fails, every block it did not reach is released instead of being skipped for the rest of the page's life.
- A change the page makes while a translation is being written to the page is no longer lost.

## [0.1.0] - 2026-09-10

First scaffold. Everything below works end to end in headless Chromium 153 and in Firefox 155, each driven through the real popup by an automated smoke test.

### Added
- On-device translation with the Bergamot engine (the same Marian NMT WebAssembly build Firefox ships), vendored under an MPL-2.0 notice with a hash-pinned fetch step.
- Model catalog read from Mozilla's Remote Settings collection, so language coverage tracks Firefox. Models download once on first use, are checked against both published SHA-256 hashes, and stay in the browser's Cache storage.
- Bilingual display (translation under the original block) as the default, with an in-place replace mode that keeps the original as a hover tooltip.
- Block-level DOM segmentation that keeps inline links and emphasis inside a sentence, honours `translate="no"`, `.notranslate`, `code`, `pre`, form fields, and open shadow roots.
- Mutation observer so single-page apps and late content get translated after the first pass.
- Show original without a reload.
- Context menu entries for the page and for a selection, with a small in-page result popover.
- Popup with page language, target language, mode toggle, download size before anything is fetched, and live progress. Options page with site rules, languages you read, a model manager, and a plain privacy statement.
- No host permission for the web. The content script is injected on demand through activeTab. The only hosts the extension can reach are the three Mozilla-operated model locations.
- Two model byte sources with one hash authority. Mozilla's Remote Settings CDN refuses Chrome user agents with a 406, so Chromium browsers fall back to Mozilla's model registry bucket, whose files match the catalog hashes byte for byte.
- Inline `translate="no"` and `.notranslate` elements inside a sentence are swapped for placeholders the engine copies verbatim and restored afterwards, and the whitespace Bergamot drops around inline code is put back.
- Translations inside open shadow roots get their block styling through an adopted stylesheet.
- Chrome MV3 (offscreen document hosts the engine) and Firefox MV3 (event page hosts it) builds from one source tree, plus headless smoke tests for both browsers that drive the real popup.
