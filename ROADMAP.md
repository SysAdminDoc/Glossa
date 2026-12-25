# Roadmap

Open work only. Items come from the 2026-09-10 research pass (see RESEARCH.md) and from what the first scaffold left unfinished. Ordered by priority, then by root-cause fixes before polish.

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
