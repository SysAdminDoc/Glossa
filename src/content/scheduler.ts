import { segmentElement, segmentLength, type Segment } from "./segmenter.ts";

// What to translate next. A long page has hundreds of blocks and the engine works through them one
// batch at a time, so the order decides whether the reader watches the text they are looking at
// turn into their language, or watches paragraphs far below the fold change while the ones in front
// of them sit in the source language.
//
// Reading positions with getBoundingClientRect per block would force a layout for every decision.
// An IntersectionObserver reports the same thing for free, and keeps reporting it as the reader
// scrolls, so the queue re-orders itself under a moving viewport. Firefox does the same with four
// observers and scroll-direction priorities; one observer plus "visible first" is most of the value.

// How much each request of a run carries. The engine translates a request in one go and hands the
// whole of it back at the end, so a full first request keeps the blocks on screen waiting for the
// last of 24. Small ones come back far sooner but run slower per character, so only the first two
// are small. Measured 2026-12-24 on es->en with the engine warm: 24 blocks (5.6K characters) in
// 1.86 s, 3 blocks in 0.28 s, 1 block in 0.09 s, the small ones about a fifth slower per character.
const BATCH_RAMP: ReadonlyArray<{ items: number; chars: number }> = [
  { items: 2, chars: 600 },
  { items: 8, chars: 2000 },
  { items: 24, chars: 6000 }
];

export function batchLimit(index: number): { items: number; chars: number } {
  return BATCH_RAMP[Math.min(Math.max(index, 0), BATCH_RAMP.length - 1)]!;
}

export interface Scheduler {
  readonly size: number;
  // The next batch, visible blocks first (after the main content, when asked), bounded by count
  // and by characters.
  next(maxItems: number, maxChars: number): Segment[];
  stop(): void;
}

// With `inMain`, the page's main content goes first, on screen and off, and the menus and sidebars
// around it after: the article is what the reader came for, and its blocks below the fold are worth
// more than a navigation bar that happens to be in view.
export function createScheduler(segments: Segment[], inMain?: (segment: Segment) => boolean): Scheduler {
  const waiting = new Set<Segment>(segments);
  const visible = new Set<Segment>();
  const byElement = new Map<Element, Segment[]>();
  for (const segment of segments) {
    const element = segmentElement(segment);
    if (!element) continue;
    const list = byElement.get(element);
    if (list) list.push(segment);
    else byElement.set(element, [segment]);
  }

  // Blocks of the main content not yet handed out. Which blocks those are is settled here, once:
  // the page (or the translation being written into it) can move or drop an element while the run
  // is under way, and a block that counted as main but no longer answers as main would never be
  // taken by the main passes, so the batches would come back empty with the rest of the page still
  // waiting.
  const main = new Set<Segment>(inMain ? segments.filter(inMain) : []);
  const isMain = (segment: Segment): boolean => main.has(segment);

  let observer: IntersectionObserver | null = null;
  if (typeof IntersectionObserver === "function") {
    observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        for (const segment of byElement.get(entry.target) ?? []) {
          if (!waiting.has(segment) && !visible.has(segment)) continue;
          if (entry.isIntersecting) {
            waiting.delete(segment);
            visible.add(segment);
          } else if (visible.delete(segment)) {
            waiting.add(segment);
          }
        }
      }
    });
    for (const element of byElement.keys()) observer.observe(element);
  }

  function take(
    from: Set<Segment>,
    batch: Segment[],
    budget: { chars: number },
    maxItems: number,
    maxChars: number,
    only?: (segment: Segment) => boolean
  ): void {
    for (const segment of from) {
      if (batch.length >= maxItems) return;
      if (only && !only(segment)) continue;
      const length = segmentLength(segment);
      if (batch.length > 0 && budget.chars + length > maxChars) return;
      batch.push(segment);
      budget.chars += length;
      from.delete(segment);
      main.delete(segment);
    }
  }

  return {
    get size(): number {
      return waiting.size + visible.size;
    },
    next(maxItems: number, maxChars: number): Segment[] {
      const batch: Segment[] = [];
      const budget = { chars: 0 };
      if (main.size > 0) {
        take(visible, batch, budget, maxItems, maxChars, isMain);
        take(waiting, batch, budget, maxItems, maxChars, isMain);
        // While any of the article is still to go, the menus and sidebars wait, even the short ones
        // that would fit in what this batch has left.
        if (main.size > 0) return batch;
      }
      take(visible, batch, budget, maxItems, maxChars);
      take(waiting, batch, budget, maxItems, maxChars);
      return batch;
    },
    stop(): void {
      observer?.disconnect();
      observer = null;
      waiting.clear();
      visible.clear();
      main.clear();
    }
  };
}

// A tab nobody is looking at should not be holding the engine. Resolves as soon as the tab is
// shown, and immediately when it already is.
export function whenVisible(): Promise<void> {
  if (typeof document === "undefined" || document.visibilityState !== "hidden") return Promise.resolve();
  return new Promise((resolve) => {
    const onChange = (): void => {
      if (document.visibilityState === "hidden") return;
      document.removeEventListener("visibilitychange", onChange);
      resolve();
    };
    document.addEventListener("visibilitychange", onChange);
  });
}
