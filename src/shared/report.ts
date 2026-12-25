import type { PageReport } from "./messages.ts";

// The text "Copy report" puts on the clipboard, for a reader to paste into an issue. It is built in
// the popup from what the page kept in memory, and the reader is the one who sends it anywhere.
// English on purpose: it is read by whoever fixes the bug, like the engine's own diagnostics. The
// HTML goes in fenced blocks so a GitHub issue shows it as code instead of rendering it.
export interface ReportContext {
  version: string;
  browser: string;
  engine: string;
}

export function formatReport(context: ReportContext, report: PageReport | undefined): string {
  const units = report?.units ?? [];
  const routes = Array.from(new Set(units.map((unit) => `${unit.sourceLanguage} -> ${unit.targetLanguage}`)));
  const lines = [
    "Glossa translation report",
    "",
    `Glossa: ${context.version}`,
    `Browser: ${context.browser}`,
    `Engine: ${context.engine}`,
    `Route: ${routes.join(", ") || "none yet"}`,
    `Display mode: ${report?.displayMode ?? "none yet"}`,
    `Blocks: the last ${units.length} sent to the engine, oldest first`
  ];
  units.forEach((unit, index) => {
    lines.push(
      "",
      `Block ${index + 1} (${unit.sourceLanguage} -> ${unit.targetLanguage})`,
      "Sent:",
      "```html",
      unit.sent,
      "```",
      "Received:",
      "```html",
      unit.received || "(nothing came back, so the block was left as it was)",
      "```"
    );
  });
  return `${lines.join("\n")}\n`;
}
