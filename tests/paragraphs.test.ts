import assert from "node:assert/strict";
import { test } from "node:test";
import { paragraphs, type TextRun } from "../src/reader/paragraphs.ts";

// Runs shaped the way pdf.js reports them: one per line here, each ending its line, y falling down
// the page, with an empty run where pdf.js marks a bare line end.
const run = (text: string, y: number, height = 12): TextRun => ({ text, x: 72, y, height, endOfLine: true });

test("lines become paragraphs at gaps, headings and column breaks, and a hyphenated word is rejoined", () => {
  const found = paragraphs([
    run("Horario de la tienda", 740, 20),
    run("La tienda abre todos los días desde las nueve de la mañana", 705),
    run("hasta las ocho de la tarde.", 690),
    { text: "", x: 0, y: 690, height: 0, endOfLine: true },
    run("Pregunte por la marca en el mostrador de la en-", 655),
    run("trada, junto a la caja.", 640),
    // The next column starts back at the top of the page.
    run("Segunda columna.", 740)
  ]);
  assert.deepEqual(found, [
    "Horario de la tienda",
    "La tienda abre todos los días desde las nueve de la mañana hasta las ocho de la tarde.",
    "Pregunte por la marca en el mostrador de la entrada, junto a la caja.",
    "Segunda columna."
  ]);
});

test("runs on one baseline join into a line, and Japanese lines join without a space", () => {
  const found = paragraphs([
    { text: "Glossa ", x: 72, y: 700, height: 12, endOfLine: false },
    { text: "traduce PDF.", x: 120, y: 700.4, height: 12, endOfLine: true },
    run("日本語の文章は", 660),
    run("改行をまたいでも続きます。", 645)
  ]);
  assert.deepEqual(found, ["Glossa traduce PDF.", "日本語の文章は改行をまたいでも続きます。"]);
});
