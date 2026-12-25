// The part of a page that holds what the reader came for: the article, the post, the answer. The
// scheduler sends its blocks before the menus and sidebars around it, so the text worth reading
// turns into the reader's language first.
//
// Readability's candidate scoring is the model (paragraph text counts for its container, link-heavy
// text counts for nothing), cut down to what ordering needs: the smallest element that holds most
// of the page's paragraph prose. Nothing is removed or hidden on the strength of it, so a wrong
// answer only costs order, never text.

// Paragraphs here are page furniture whatever their length.
const FURNITURE = "nav, header, footer, aside, [role='navigation'], [role='banner'], [role='contentinfo'], [role='complementary']";
// A paragraph shorter than this is a caption or a label, not prose.
const MIN_PARAGRAPH = 25;
// Below this much prose there is no article to put first.
const MIN_TOTAL = 400;
// The share of the page's prose the main content has to hold.
const SHARE = 0.75;

export function findMainContent(doc: Document): Element | null {
  const body = doc.body;
  if (!body) return null;
  const sums = new Map<Element, number>();
  let total = 0;
  for (const paragraph of body.querySelectorAll("p")) {
    if (paragraph.closest(FURNITURE)) continue;
    const length = (paragraph.textContent ?? "").trim().length;
    if (length < MIN_PARAGRAPH) continue;
    let linked = 0;
    for (const link of paragraph.querySelectorAll("a")) linked += (link.textContent ?? "").trim().length;
    // A paragraph that is mostly links is a list of related pages, not the article.
    if (linked * 2 > length) continue;
    total += length;
    for (let element = paragraph.parentElement; element && element !== body; element = element.parentElement) {
      sums.set(element, (sums.get(element) ?? 0) + length);
    }
  }
  if (total < MIN_TOTAL) return null;
  // Every element holding more than half the prose sits on one chain of ancestors, so the deepest
  // one past the share is the tightest box around the article.
  let best: Element | null = null;
  let bestDepth = -1;
  for (const [element, sum] of sums) {
    if (sum < total * SHARE) continue;
    let depth = 0;
    for (let up = element.parentElement; up; up = up.parentElement) depth++;
    if (depth > bestDepth) {
      best = element;
      bestDepth = depth;
    }
  }
  return best;
}
