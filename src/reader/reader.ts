// pdf.js (Apache License 2.0, Mozilla and contributors, https://github.com/mozilla/pdf.js) reads the
// text layer. Its license ships in the build as LICENSE.pdfjs.txt.
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist";
import { batchLimit } from "../content/scheduler.ts";
import { api } from "../shared/api.ts";
import { formatBytes } from "../shared/hash.ts";
import { languageLabel, languageName, localize, t } from "../shared/i18n.ts";
import { isRtlLanguage, knownLanguageCodes } from "../shared/languages.ts";
import type { DetectRequest, DetectResponse, ModelsListResponse, ProgressEvent, TranslateRequest, TranslateResponse } from "../shared/messages.ts";
import { loadSettings } from "../shared/settings.ts";
import { sendUi } from "../shared/ui-client.ts";
import { paragraphs, type TextRun } from "./paragraphs.ts";

// Glossa's own PDF reader. Neither browser lets an extension into its built-in PDF viewer (Chrome's
// is a component extension, Firefox's a privileged page), so the popup opens the file here instead.
// pdf.js reads the text layer, the runs become paragraphs, and each paragraph gets its translation
// underneath, through the same engine and the same messages as a web page.

const $ = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element #${id}`);
  return element as T;
};

const statusLine = $<HTMLParagraphElement>("status");
const sourceSelect = $<HTMLSelectElement>("source");
const targetSelect = $<HTMLSelectElement>("target");
const translateButton = $<HTMLButtonElement>("translate");
const pagesBox = $<HTMLElement>("pages");

// Every paragraph worth sending, in reading order, with the element it sits in.
const units: Array<{ text: string; element: HTMLParagraphElement; translation: HTMLParagraphElement | null }> = [];
let detected: string | null = null;
let busy = false;

function setStatus(text: string, tone: "" | "ok" | "warn" | "error" = ""): void {
  statusLine.textContent = text;
  statusLine.className = `status ${tone}`.trim();
}

function fill(select: HTMLSelectElement, codes: string[], selected: string | null, detect: boolean): void {
  select.replaceChildren();
  if (detect) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = t("popupDetectAutomatically");
    select.append(option);
  }
  for (const code of Array.from(new Set(codes)).sort((a, b) => languageLabel(a).localeCompare(languageLabel(b)))) {
    const option = document.createElement("option");
    option.value = code;
    option.textContent = languageLabel(code);
    select.append(option);
  }
  if (selected && codes.includes(selected)) select.value = selected;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// The engine answers in HTML. Only its text is used, so nothing it sends can become markup here.
function textOf(html: string): string {
  return new DOMParser().parseFromString(html, "text/html").body.textContent ?? "";
}

async function readPdf(file: string): Promise<void> {
  let data: ArrayBuffer;
  try {
    // Cookies go along, so a PDF behind the site's own sign-in opens as it did in the tab.
    const response = await fetch(file, { credentials: "include" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    data = await response.arrayBuffer();
  } catch (error) {
    setStatus(t("readerOpenFailed", error instanceof Error ? error.message : String(error)), "error");
    return;
  }
  GlobalWorkerOptions.workerSrc = api.runtime.getURL("pdfjs/pdf.worker.min.mjs");
  const task = getDocument({
    data,
    cMapUrl: api.runtime.getURL("pdfjs/cmaps/"),
    cMapPacked: true,
    disableFontFace: true,
    verbosity: 0
  });
  const pdf = await task.promise;
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    const content = await page.getTextContent();
    const runs: TextRun[] = [];
    for (const item of content.items) {
      if (!("str" in item)) continue;
      runs.push({ text: item.str, x: item.transform[4] ?? 0, y: item.transform[5] ?? 0, height: item.height, endOfLine: item.hasEOL });
    }
    const found = paragraphs(runs);
    if (found.length === 0) continue;
    const section = document.createElement("section");
    section.className = "page";
    const heading = document.createElement("h2");
    heading.textContent = t("readerPage", String(number));
    section.append(heading);
    for (const text of found) {
      const element = document.createElement("p");
      element.textContent = text;
      section.append(element);
      // A page number or a row of figures has nothing to translate.
      if (/\p{L}/u.test(text)) units.push({ text, element, translation: null });
    }
    pagesBox.append(section);
    page.cleanup();
  }
  // The text is all that is needed; the worker and the file's bytes can go.
  const pageCount = pdf.numPages;
  await task.destroy();
  if (units.length === 0) {
    setStatus(t("readerNoText"), "warn");
    return;
  }
  setStatus(t("readerReady", String(pageCount), String(units.length)));
}

async function detectLanguage(): Promise<void> {
  const sample = units.map((unit) => unit.text).join("\n").slice(0, 4000);
  const request: DetectRequest = { type: "glossa:detect", sample, htmlLang: null };
  const response = (await api.runtime.sendMessage(request)) as DetectResponse | undefined;
  detected = response?.language ?? null;
  if (detected && Array.from(sourceSelect.options).some((option) => option.value === detected)) {
    sourceSelect.options[0]!.textContent = `${t("popupDetectAutomatically")} (${languageLabel(detected)})`;
  }
}

async function translate(): Promise<void> {
  if (busy) return;
  const source = sourceSelect.value || detected;
  const target = targetSelect.value;
  if (!source) {
    setStatus(t("readerPickSource"), "warn");
    return;
  }
  if (source === target) {
    setStatus(t("readerSameLanguage", languageName(source)), "warn");
    return;
  }
  busy = true;
  translateButton.disabled = true;
  for (const unit of units) {
    unit.translation?.remove();
    unit.translation = null;
  }
  let done = 0;
  let notice: string | null = null;
  try {
    for (let sent = 0, next = 0; next < units.length; sent++) {
      const limit = batchLimit(sent);
      const batch: typeof units = [];
      let chars = 0;
      while (next < units.length && batch.length < limit.items && (batch.length === 0 || chars + units[next]!.text.length <= limit.chars)) {
        chars += units[next]!.text.length;
        batch.push(units[next++]!);
      }
      setStatus(t("readerTranslating", String(done), String(units.length)));
      const request: TranslateRequest = {
        type: "glossa:translate",
        sourceLanguage: source,
        targetLanguage: target,
        fragments: batch.map((unit) => escapeHtml(unit.text))
      };
      const response = (await api.runtime.sendMessage(request)) as TranslateResponse | undefined;
      if (!response || !response.ok) {
        setStatus(response?.error ?? t("pageEngineSilent"), "error");
        return;
      }
      if (response.notice) notice = response.notice;
      batch.forEach((unit, slot) => {
        const text = textOf(response.fragments[slot] ?? "").trim();
        if (!text) return;
        const element = document.createElement("p");
        element.className = "translation";
        element.lang = target;
        element.dir = isRtlLanguage(target) ? "rtl" : "auto";
        element.textContent = text;
        unit.element.after(element);
        unit.translation = element;
        done++;
      });
    }
    const finished = t("readerDone", String(done));
    setStatus(notice ? `${finished} ${notice}` : finished, notice ? "warn" : "ok");
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), "error");
  } finally {
    busy = false;
    translateButton.disabled = false;
  }
}

// A first translation downloads the model; the engine reports how far it has got.
api.runtime.onMessage.addListener((message: unknown) => {
  const event = message as ProgressEvent;
  if (event?.type !== "glossa:progress" || !busy) return;
  if (event.phase === "download") setStatus(t("popupDownloading", event.pairKey, formatBytes(event.loadedBytes), formatBytes(event.totalBytes)));
});

async function init(): Promise<void> {
  localize();
  const file = new URLSearchParams(location.search).get("file") ?? "";
  let url: URL | null = null;
  try {
    url = new URL(file);
  } catch {
    url = null;
  }
  if (!url || !/^(https?|file):$/.test(url.protocol)) {
    setStatus(t("readerNoFile"), "error");
    return;
  }
  const name = decodeURIComponent(url.pathname.split("/").pop() || url.host);
  $("file-name").textContent = name;
  document.title = `${name} · Glossa`;
  const original = $<HTMLAnchorElement>("original");
  original.href = url.href;
  original.hidden = false;

  const settings = await loadSettings();
  let codes = knownLanguageCodes();
  try {
    const models = await sendUi<ModelsListResponse>({ type: "glossa:models:list" });
    if (models.targets.length > 0 && settings.engine !== "chrome") codes = Array.from(new Set([...models.sources, ...models.targets]));
  } catch {
    // The static list stands in; translating will report the real problem.
  }
  fill(sourceSelect, codes, null, true);
  fill(targetSelect, codes, settings.targetLanguage, false);
  translateButton.addEventListener("click", () => void translate());

  try {
    await readPdf(url.href);
  } catch (error) {
    setStatus(t("readerOpenFailed", error instanceof Error ? error.message : String(error)), "error");
    return;
  }
  if (units.length === 0) return;
  await detectLanguage();
  translateButton.disabled = false;
}

void init();
