// A PDF has no paragraphs, only runs of text placed on a page. pdf.js's text layer gives each run
// with its position, and this puts them back into lines and the lines into paragraphs, which is
// what the engine needs: a sentence cut at every line end translates badly, and a whole page in one
// block is too long and loses its structure.

export interface TextRun {
  text: string;
  // Baseline position in PDF units, y growing upwards, as pdf.js reports it (transform[4], [5]).
  x: number;
  y: number;
  // Glyph height of the run, roughly its font size.
  height: number;
  // pdf.js marks the run that ends a line.
  endOfLine: boolean;
}

interface Line {
  text: string;
  y: number;
  height: number;
}

// Scripts written without spaces between words, so a line break inside them joins with nothing.
const NO_SPACE_SCRIPT = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef\u0e00-\u0e7f]/;

function lines(runs: TextRun[]): Line[] {
  const out: Line[] = [];
  let current: Line | null = null;
  const close = (): void => {
    if (current && current.text.trim()) out.push({ ...current, text: current.text.replace(/\s+/g, " ").trim() });
    current = null;
  };
  for (const run of runs) {
    // A run well above or below the line it would join starts a new one, whatever pdf.js says.
    if (current && run.text && Math.abs(run.y - current.y) > 0.6 * Math.max(run.height, current.height, 1)) close();
    if (run.text) {
      if (!current) current = { text: "", y: run.y, height: run.height };
      current.text += run.text;
      current.height = Math.max(current.height, run.height);
    }
    if (run.endOfLine) close();
  }
  close();
  return out;
}

function join(left: string, right: string): string {
  // A word hyphenated across a line break: "trans-" + "lation".
  if (/[a-zà-ÿ]-$/i.test(left) && /^[a-zà-ÿ]/.test(right)) return left.slice(0, -1) + right;
  const last = left.slice(-1);
  const first = right.charAt(0);
  if (NO_SPACE_SCRIPT.test(last) && NO_SPACE_SCRIPT.test(first)) return left + right;
  return `${left} ${right}`;
}

export function paragraphs(runs: TextRun[]): string[] {
  const out: string[] = [];
  let text = "";
  let previous: Line | null = null;
  for (const line of lines(runs)) {
    const size = Math.max(line.height, 1);
    const gap = previous ? previous.y - line.y : 0;
    // A new paragraph after a blank line's worth of space, at a change of font size (a heading),
    // or when the text jumps back up the page (the next column).
    const fresh =
      !previous ||
      gap > 1.8 * size ||
      gap < -0.5 * size ||
      Math.abs(line.height - previous.height) > 0.2 * Math.max(line.height, previous.height);
    if (fresh && text) {
      out.push(text);
      text = "";
    }
    text = text ? join(text, line.text) : line.text;
    previous = line;
  }
  if (text) out.push(text);
  return out;
}
