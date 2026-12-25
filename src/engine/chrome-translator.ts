import type { RouteStatus } from "../shared/messages.ts";
import type { TranslatorConstructor, TranslatorInstance } from "../shared/translator.d.ts";

// Chrome's on-device Translator (Chrome 138+) as a second engine, opted into from the settings.
// It runs in the offscreen document next to Bergamot: that is a Window on the extension's own origin,
// which is what the API needs. A content script will not do. There the API answers for the page's
// origin, which keeps reporting "downloadable" after the pack is on disk and refuses create()
// without a gesture in the page itself.
//
// The first download of a pack needs a user gesture on the extension's origin, so it starts from the
// popup's Translate click, both in the popup and here (claimPack). Everything after that (the page,
// a selection, a field, an "always" site) goes through here with no gesture at all. Nothing in this path talks to Mozilla's hosts:
// the packs come from Chrome's own component updater.

// Error texts the background turns into localised messages. The offscreen document has no
// chrome.i18n, so it cannot say these itself.
export const CHROME_NEEDS_DOWNLOAD = "glossa:chrome-needs-download";
export const CHROME_UNAVAILABLE = "glossa:chrome-unavailable";
export const CHROME_TOO_LONG = "glossa:chrome-too-long";
export const CHROME_PACK_UNDELIVERED = "glossa:chrome-pack-undelivered";

// How long a pack download may go without a word from Chrome before it counts as lost. On a profile
// that has never finished a Translator download, Chrome 158 refuses the first one after about a
// minute (NotSupportedError) or never answers at all, whoever asks (release check, 2026-12-07: six
// stalled smokes in a row, 7 of 9 warm-up downloads refused). A download that is really coming
// reports progress, and every report starts the wait over.
export const PACK_STALL_MS = 180_000;

// Chrome's create(), bounded, so a pack Chrome never delivers ends in an error the reader can act
// on instead of a page that waits forever. A NotSupportedError for a pair Chrome still offers is the
// same refusal: an unsupported pair says "unavailable" before anyone asks for it.
export function createTranslator(
  api: TranslatorConstructor,
  languages: { sourceLanguage: string; targetLanguage: string },
  progress: ((fraction: number) => void) | null,
  stallMs: number = PACK_STALL_MS
): Promise<TranslatorInstance> {
  return new Promise<TranslatorInstance>((resolve, reject) => {
    const controller = new AbortController();
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      finish();
    };
    const arm = () => {
      if (settled) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (settled) return;
        settle(() => reject(new Error(CHROME_PACK_UNDELIVERED)));
        controller.abort();
      }, stallMs);
    };
    arm();
    api
      .create({
        ...languages,
        signal: controller.signal,
        monitor: (monitor) =>
          monitor.addEventListener("downloadprogress", (event) => {
            arm();
            progress?.(event.loaded);
          })
      })
      .then(
        (translator) => {
          if (settled) translator.destroy();
          else settle(() => resolve(translator));
        },
        async (error: unknown) => {
          if (settled) return;
          const refused = (error as { name?: unknown } | null)?.name === "NotSupportedError" && (await stillOffered(api, languages));
          settle(() => reject(refused ? new Error(CHROME_PACK_UNDELIVERED) : error));
        }
      );
  });
}

async function stillOffered(api: TranslatorConstructor, languages: { sourceLanguage: string; targetLanguage: string }): Promise<boolean> {
  try {
    const availability = await api.availability(languages);
    return availability === "downloadable" || availability === "downloading";
  } catch {
    return false;
  }
}

function isQuotaError(error: unknown): boolean {
  return (error as { name?: unknown } | null)?.name === "QuotaExceededError";
}

function describeFailure(error: unknown): Error {
  if (isQuotaError(error)) return new Error(CHROME_TOO_LONG);
  return error instanceof Error ? error : new Error(String(error));
}

// Where a long block may be cut: after a sentence end that sits outside every inline element, so
// each part carries whole tags and the renderer still finds every id. Western marks need the space
// after them ("3.14" and "e.g.x" stay whole); CJK, Arabic and Devanagari marks do not. Quotes and
// brackets that close the sentence stay with it.
const SENTENCE_END = /[.!?\u2026\u3002\uff01\uff1f\u061f\u0964]/;
const SPACELESS_END = /[\u3002\uff01\uff1f\u061f\u0964]/;
const CLOSERS = "\"')]}\u00bb\u201d\u2019\u300d\u300f\uff09";
const VOID_TAG = /^<(?:area|br|col|embed|hr|img|input|source|track|wbr)\b/i;

export function splitSentences(html: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let index = 0;
  while (index < html.length) {
    const char = html[index] ?? "";
    if (char === "<") {
      const close = html.indexOf(">", index);
      if (close < 0) break;
      const tag = html.slice(index, close + 1);
      if (tag.startsWith("</")) depth = Math.max(0, depth - 1);
      else if (!tag.startsWith("<!") && !tag.endsWith("/>") && !VOID_TAG.test(tag)) depth++;
      index = close + 1;
      continue;
    }
    if (depth === 0 && SENTENCE_END.test(char)) {
      let end = index + 1;
      while (end < html.length && CLOSERS.includes(html[end] ?? "")) end++;
      const spaced = /\s/.test(html[end] ?? "");
      if (spaced || SPACELESS_END.test(char)) {
        while (end < html.length && /\s/.test(html[end] ?? "")) end++;
        if (end < html.length) {
          parts.push(html.slice(start, end));
          start = end;
        }
        index = end;
        continue;
      }
    }
    index++;
  }
  parts.push(html.slice(start));
  return parts.filter((part) => part.length > 0);
}

// Chrome refuses input over its per-call quota with a QuotaExceededError, and its `inputQuota` is
// null (Chrome 152), so the quota is found by asking. A refused run of sentences is cut in two by
// length and each half asked again, so a block is cut only as often as the quota needs and each
// part keeps as much context as fits. Only a single sentence over the quota is left untranslated.
// `whole` marks the block as the page sent it, which goes to Chrome untouched.
async function translateRun(translator: TranslatorInstance, run: string[], whole = false): Promise<string> {
  const html = run.join("");
  try {
    return whole ? await translator.translate(html) : await translateTrimmed(translator, html);
  } catch (error) {
    if (!isQuotaError(error)) throw error;
    const pieces = run.length > 1 ? run : splitSentences(html);
    if (pieces.length < 2) throw error;
    const total = html.length;
    let middle = 1;
    for (let length = pieces[0]?.length ?? 0; middle < pieces.length - 1 && length < total / 2; middle++) {
      length += pieces[middle]?.length ?? 0;
    }
    const [head, tail] = await Promise.all([
      translateRun(translator, pieces.slice(0, middle)),
      translateRun(translator, pieces.slice(middle))
    ]);
    return head + tail;
  }
}

// A part ends in the space that followed its sentence. Chrome drops it from the translation, so it
// goes back on afterwards and the parts join the way the source sentences did.
async function translateTrimmed(translator: TranslatorInstance, html: string): Promise<string> {
  const body = html.trimEnd();
  return (await translator.translate(body)) + html.slice(body.length);
}

function translatorApi(): TranslatorConstructor | null {
  const candidate = (globalThis as { Translator?: TranslatorConstructor }).Translator;
  return candidate && typeof candidate.create === "function" ? candidate : null;
}

export function chromeTranslatorAvailable(): boolean {
  return translatorApi() !== null;
}

export class ChromeEngine {
  // One translator per pair, shared by every request for it. A failed create is not kept: the next
  // request tries again, which is what makes "download it from the popup, then retry" work.
  private readonly translators = new Map<string, Promise<TranslatorInstance>>();
  // Translators a claim can hand out as they are: started with the user's click, or already made.
  private readonly usable = new WeakSet<Promise<TranslatorInstance>>();

  private readonly stallMs: number;

  constructor(stallMs: number = PACK_STALL_MS) {
    this.stallMs = stallMs;
  }

  // Start the pack download here, in the document that outlives the popup. Without it, a popup
  // closed mid-download leaves this document with a pack it cannot open: create() refuses without a
  // click while the pack is not ready, and Chrome answers "downloadable" here for the whole download,
  // never "downloading", so a pack on its way looks like one nobody asked for (Chrome 153, probed
  // 2026-09-23). A message from the popup brings its click here for a few seconds, and a create()
  // started with it keeps downloading after the popup is gone. Returns the download, or null when
  // this document has no click to start it with.
  claimPack(sourceLanguage: string, targetLanguage: string, progress: (fraction: number) => void): Promise<TranslatorInstance> | null {
    const activation = (globalThis as { navigator?: { userActivation?: { isActive?: boolean } } }).navigator?.userActivation;
    if (!activation?.isActive) return null;
    const known = this.translators.get(`${sourceLanguage}->${targetLanguage}`);
    if (known && this.usable.has(known)) return known;
    // One started without a click (another tab's batch, an "always" site) is about to be refused for
    // want of one. Whatever waits on it gets that answer; from here on the pair waits for this one.
    return this.start(sourceLanguage, targetLanguage, progress, true);
  }

  async routeStatus(sourceLanguage: string, targetLanguage: string): Promise<RouteStatus> {
    const base: RouteStatus = {
      sourceLanguage,
      targetLanguage,
      hops: null,
      installed: false,
      downloadBytes: 0,
      catalogAgeMs: null,
      catalogError: null
    };
    const api = translatorApi();
    if (!api || sourceLanguage === targetLanguage) return base;
    let availability: string;
    try {
      availability = await api.availability({ sourceLanguage, targetLanguage });
    } catch {
      // An unknown language tag throws rather than answering "unavailable".
      availability = "unavailable";
    }
    if (availability === "unavailable") return base;
    const installed = availability === "available";
    // Chrome does not say how big a pack is, so the size is left at zero and the popup words it
    // without one.
    return {
      ...base,
      hops: [{ pairKey: `${sourceLanguage}->${targetLanguage}`, installed, downloadBytes: 0, bytes: 0 }],
      installed
    };
  }

  async translate(
    sourceLanguage: string,
    targetLanguage: string,
    fragments: string[]
  ): Promise<{ fragments: string[]; inferenceMs: number; notice?: string }> {
    const started = performance.now();
    const translator = await this.translator(sourceLanguage, targetLanguage);
    // Each fragment is one block of HTML. Chrome keeps inline tags and their attributes in place,
    // including the ids the renderer uses to put text back into the page's own elements.
    // A block over Chrome's quota is cut at sentence ends first (translateRun). One Chrome still
    // refuses (a single sentence over the quota, or a passing failure) must not take the page down
    // with it, not even when it is the only block in its batch, which is how the scheduler sends a
    // long one. It comes back empty, the renderer leaves it in its own language, and the notice says
    // why while the rest of the page carries on.
    const settled = await Promise.allSettled(
      fragments.map((fragment) => (fragment.trim() ? translateRun(translator, [fragment], true) : Promise.resolve(fragment)))
    );
    const failures = settled.flatMap((result) => (result.status === "rejected" ? [result.reason as unknown] : []));
    return {
      fragments: settled.map((result) => (result.status === "fulfilled" ? result.value : "")),
      inferenceMs: Math.round(performance.now() - started),
      ...(failures.length > 0 ? { notice: describeFailure(failures[0]).message } : {})
    };
  }

  // A translation that asks while a claimed download is running gets that download's translator,
  // which is how the page waits for the pack.
  private translator(sourceLanguage: string, targetLanguage: string): Promise<TranslatorInstance> {
    return this.translators.get(`${sourceLanguage}->${targetLanguage}`) ?? this.start(sourceLanguage, targetLanguage, null, false);
  }

  private start(
    sourceLanguage: string,
    targetLanguage: string,
    progress: ((fraction: number) => void) | null,
    clicked: boolean
  ): Promise<TranslatorInstance> {
    const key = `${sourceLanguage}->${targetLanguage}`;
    const api = translatorApi();
    if (!api) return Promise.reject(new Error(CHROME_UNAVAILABLE));
    const created: Promise<TranslatorInstance> = createTranslator(api, { sourceLanguage, targetLanguage }, progress, this.stallMs).then(
      (translator) => {
        this.usable.add(created);
        return translator;
      },
      (error: unknown) => {
        // A claim may have replaced this one in the meantime, and that one stays.
        if (this.translators.get(key) === created) this.translators.delete(key);
        const name = (error as { name?: unknown } | null)?.name;
        // The pack is not on disk yet, and only a gesture can start the download.
        if (name === "NotAllowedError") throw new Error(CHROME_NEEDS_DOWNLOAD);
        throw error instanceof Error ? error : new Error(String(error));
      }
    );
    if (clicked) this.usable.add(created);
    this.translators.set(key, created);
    return created;
  }

  // Called when the engine host goes idle. A translator holds the model in memory.
  release(): void {
    for (const pending of this.translators.values()) {
      pending.then((translator) => translator.destroy(), () => undefined);
    }
    this.translators.clear();
  }
}
