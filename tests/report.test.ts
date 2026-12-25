import assert from "node:assert/strict";
import { test } from "node:test";
import { formatReport } from "../src/shared/report.ts";

test("the copied report names the setup and fences each block's HTML", () => {
  const text = formatReport(
    { version: "0.4.0", browser: "Mozilla/5.0 Test", engine: "Bergamot" },
    {
      displayMode: "replace",
      units: [
        { sourceLanguage: "es", targetLanguage: "en", sent: '<b id="g1">Hola</b> mundo', received: '<b id="g1">Hello</b> world' },
        { sourceLanguage: "es", targetLanguage: "en", sent: "Adiós", received: "" }
      ]
    }
  );
  for (const line of ["Glossa: 0.4.0", "Browser: Mozilla/5.0 Test", "Engine: Bergamot", "Route: es -> en", "Display mode: replace"]) {
    assert.ok(text.includes(`${line}\n`), `missing "${line}"`);
  }
  assert.ok(text.includes('Sent:\n```html\n<b id="g1">Hola</b> mundo\n```\nReceived:\n```html\n<b id="g1">Hello</b> world\n```'));
  assert.ok(text.includes("Received:\n```html\n(nothing came back"), "an empty answer reads as nothing, not as a blank block");
  assert.match(formatReport({ version: "0.4.0", browser: "x", engine: "Bergamot" }, undefined), /Route: none yet\n/);
});
