import type { ModelsListResponse, RouteStatus } from "../shared/messages.ts";

// A LibreTranslate server the user runs, as a third engine. Unlike Bergamot and Chrome's translator
// this one sends page text off the device, to that one host and nowhere else, which is why it is
// opt-in, limited to https (or http on this computer), and named in the popup while it is selected.
// API: https://docs.libretranslate.com/guides/api_usage/

export interface LibreServer {
  // Normalised base address ending in "/".
  url: string;
  // Sent as `api_key` when set. Servers started without --api-keys ignore it.
  apiKey: string;
}

interface LibreLanguage {
  code: string;
  targets?: string[];
}

const LANGUAGES_TTL_MS = 10 * 60 * 1000;
const LANGUAGES_TIMEOUT_MS = 10_000;
const TRANSLATE_TIMEOUT_MS = 120_000;

// Older servers (Argos's own codes) spell a few languages differently from the catalog.
const SERVER_ALIASES: Record<string, string[]> = {
  "zh-Hans": ["zh-Hans", "zh"],
  "zh-Hant": ["zh-Hant", "zt"],
  pt: ["pt", "pb"],
  nb: ["nb", "no"]
};
const GLOSSA_CODES: Record<string, string> = { zh: "zh-Hans", zt: "zh-Hant", pb: "pt", no: "nb" };

export function serverCode(code: string, available: Set<string>): string | null {
  return (SERVER_ALIASES[code] ?? [code]).find((candidate) => available.has(candidate)) ?? null;
}

export function glossaCode(code: string): string {
  return GLOSSA_CODES[code] ?? code;
}

class LibreError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export class LibreEngine {
  private cache: { url: string; at: number; languages: LibreLanguage[] } | null = null;

  async languages(server: LibreServer): Promise<LibreLanguage[]> {
    if (this.cache?.url === server.url && Date.now() - this.cache.at < LANGUAGES_TTL_MS) return this.cache.languages;
    const languages = await this.call<LibreLanguage[]>(server, "languages", null, LANGUAGES_TIMEOUT_MS);
    if (!Array.isArray(languages)) throw new Error(`${hostOf(server)} did not answer like a LibreTranslate server`);
    this.cache = { url: server.url, at: Date.now(), languages };
    return languages;
  }

  async routeStatus(server: LibreServer, sourceLanguage: string, targetLanguage: string): Promise<RouteStatus> {
    const base: RouteStatus = {
      sourceLanguage,
      targetLanguage,
      hops: null,
      installed: false,
      downloadBytes: 0,
      catalogAgeMs: null,
      catalogError: null
    };
    let pair: { source: string; target: string } | null;
    try {
      pair = await this.pair(server, sourceLanguage, targetLanguage);
    } catch (error) {
      return { ...base, catalogError: error instanceof Error ? error.message : String(error) };
    }
    if (!pair) return base;
    // Nothing to download: the server holds its own models.
    return { ...base, hops: [{ pairKey: `${sourceLanguage}->${targetLanguage}`, installed: true, downloadBytes: 0, bytes: 0 }], installed: true };
  }

  // The popup and options lists show what the server translates, in the catalog's spelling.
  async coverage(server: LibreServer): Promise<Pick<ModelsListResponse, "sources" | "targets" | "catalogError">> {
    try {
      const languages = await this.languages(server);
      const sources = languages.filter((language) => (language.targets ?? []).length > 0).map((language) => glossaCode(language.code));
      const targets = new Set(languages.flatMap((language) => (language.targets ?? []).map(glossaCode)));
      return { sources: Array.from(new Set(sources)), targets: Array.from(targets), catalogError: null };
    } catch (error) {
      return { sources: [], targets: [], catalogError: error instanceof Error ? error.message : String(error) };
    }
  }

  // One request for the whole batch. A server with a per-request character limit refuses a batch
  // that a single block would fit in, so a refused batch is asked again block by block, and only a
  // block the server refuses on its own comes back empty, with the server's reason as the notice.
  async translate(
    server: LibreServer,
    sourceLanguage: string,
    targetLanguage: string,
    fragments: string[]
  ): Promise<{ fragments: string[]; inferenceMs: number; notice?: string }> {
    const started = performance.now();
    const pair = await this.pair(server, sourceLanguage, targetLanguage);
    if (!pair) throw new Error(`${hostOf(server)} cannot translate ${sourceLanguage} to ${targetLanguage}`);
    const ask = async (q: string[]): Promise<string[]> => {
      const body = { q, source: pair.source, target: pair.target, format: "html", ...(server.apiKey ? { api_key: server.apiKey } : {}) };
      const answer = await this.call<{ translatedText?: unknown }>(server, "translate", body, TRANSLATE_TIMEOUT_MS);
      const text = answer.translatedText;
      if (!Array.isArray(text) || text.length !== q.length) throw new Error(`${hostOf(server)} sent back an answer Glossa cannot read`);
      return text.map((entry) => (typeof entry === "string" ? entry : ""));
    };
    try {
      return { fragments: await ask(fragments), inferenceMs: Math.round(performance.now() - started) };
    } catch (error) {
      if (!(error instanceof LibreError) || error.status !== 400 || fragments.length === 1) throw error;
    }
    const settled = await Promise.allSettled(fragments.map((fragment) => ask([fragment])));
    const failure = settled.find((result): result is PromiseRejectedResult => result.status === "rejected");
    return {
      fragments: settled.map((result) => (result.status === "fulfilled" ? (result.value[0] ?? "") : "")),
      inferenceMs: Math.round(performance.now() - started),
      ...(failure ? { notice: failure.reason instanceof Error ? failure.reason.message : String(failure.reason) } : {})
    };
  }

  private async pair(server: LibreServer, sourceLanguage: string, targetLanguage: string): Promise<{ source: string; target: string } | null> {
    const languages = await this.languages(server);
    const source = serverCode(sourceLanguage, new Set(languages.map((language) => language.code)));
    const entry = languages.find((language) => language.code === source);
    const target = entry ? serverCode(targetLanguage, new Set(entry.targets ?? [])) : null;
    return source && target ? { source, target } : null;
  }

  private async call<T>(server: LibreServer, path: string, body: unknown, timeoutMs: number): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${server.url}${path}`, {
        method: body === null ? "GET" : "POST",
        headers: body === null ? {} : { "content-type": "application/json" },
        ...(body === null ? {} : { body: JSON.stringify(body) }),
        credentials: "omit",
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (error) {
      const reason = error instanceof Error && error.name === "TimeoutError" ? "it did not answer in time" : "it could not be reached";
      throw new Error(`LibreTranslate at ${hostOf(server)}: ${reason}`);
    }
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      const said = (parsed as { error?: unknown } | null)?.error;
      throw new LibreError(`LibreTranslate at ${hostOf(server)}: ${typeof said === "string" ? said : `HTTP ${response.status}`}`, response.status);
    }
    return parsed as T;
  }

  forget(): void {
    this.cache = null;
  }
}

function hostOf(server: LibreServer): string {
  return new URL(server.url).host;
}
