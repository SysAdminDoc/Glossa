# Roadmap

Open work only. Items come from the 2026-09-10 research pass (see RESEARCH.md) and from what the first scaffold left unfinished. Ordered by priority, then by root-cause fixes before polish.

Held items are in Roadmap_Blocked.md.

### P2

- [ ] P2 — G-76 — Links in a translated sentence land on the wrong words
  Why: after confirming the citation fix in #5 (main at ab470b1, the Genshin Impact Wikipedia article), fractal39 saw link text given to the wrong link with another link left empty, and links that take in the prose around them. A minimal case was promised as a separate report and isn't filed yet (2026-12-24).
  Evidence: the #5 comment of 2026-12-25 01:06 UTC. ab470b1 is older than the split fix for partly matched tags (307dc5b), so check 0.5.0 before anything else. The engine puts inline tags back by word alignment, which is at its weakest when the target language reorders the sentence.
  Touches: src/content/segmenter.ts and src/content/renderer.ts (how a tag's id is matched on the way back), the engine call's HTML options, tests
  Acceptance: on that article no link comes back empty and no link holds prose that sat outside it in the source, and a unit test pins the case.
  Complexity: M
  State: not reproduced here. Next: load 0.5.0, translate the article, list the links whose text came back empty or grew past the source link's own words.
