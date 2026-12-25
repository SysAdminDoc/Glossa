import { api } from "../shared/api.ts";
import {
  catalogEnvironment,
  languageCoverage,
  pairKey,
  planRoute,
  routeBytes,
  routeDownloadBytes,
  type CatalogEnvironment,
  type ModelFileType,
  type ModelRecord,
  type PairFiles
} from "../shared/catalog.ts";
import {
  UI_TARGET,
  type EngineRequest,
  type ModelsListResponse,
  type ProgressEvent,
  type RouteStatus
} from "../shared/messages.ts";
import { ModelStore, type PairBytes } from "./model-store.ts";
import { ChromeEngine } from "./chrome-translator.ts";
import { LibreEngine } from "./libretranslate.ts";
import { prepareForEngine, restoreEdges } from "./text-prep.ts";
import { referenceScore, type HopQuality } from "../shared/quality.ts";
import type { WorkerModelInput, WorkerRequest, WorkerResponse, WorkerStatus } from "./bergamot.worker.ts";

// The engine host runs wherever a Worker can live long enough to keep a 40 MB model warm:
// Chrome's offscreen document, or Firefox's background page. It serialises translation requests
// into the worker, fetches models through the store, and publishes download progress to any open
// popup or options page.

const DEFAULT_CATALOG_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// The engine idles out. Firefox uses 15 seconds per engine and discards it when a tab goes away;
// this releases the worker, its models, and on Chrome the whole document hosting them. The user can
// keep it longer, and each request says how long (the host cannot read settings on Chrome).
const DEFAULT_ENGINE_IDLE_MS = 15_000;

// A WebAssembly module whose body is `(module (func (result v128) (v128.const i32x4 0 0 0 0)))`.
// It compiles only where SIMD is available, which is what the engine needs and what a pre-SSE4.1
// desktop CPU, a 32-bit ARM phone, or a browser with its WASM optimiser switched off does not have.
export const SIMD_PROBE = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7b, 0x03,
  0x02, 0x01, 0x00, 0x0a, 0x16, 0x01, 0x14, 0x00, 0xfd, 0x0c, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0b
]);

export const NO_SIMD_MESSAGE =
  "This computer's processor lacks the SIMD instructions the engine needs. On a desktop that means " +
  "a CPU older than SSE4.1; in Brave or Chrome it can also mean the WebAssembly optimiser is " +
  "switched off for this site.";

// Never cached across sessions: Firefox 149 shipped a bug where a stale unsupported verdict stuck
// (Bugzilla 2019140). One check per engine host is cheap.
export function supportsSimd(): boolean {
  try {
    return WebAssembly.validate(SIMD_PROBE);
  } catch {
    return false;
  }
}

// One retry per host. A second crash on the same batch is a real failure, not a hiccup.
const MAX_RESTARTS = 1;

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void };

export class EngineHost {
  readonly store = new ModelStore();
  // Chrome's built-in Translator, used instead of Bergamot when the user picked it.
  readonly chrome = new ChromeEngine();
  // The user's own LibreTranslate server, when they picked that instead.
  readonly libre = new LibreEngine();
  // Called when the engine has been idle long enough to release everything it holds.
  onIdle: (() => void) | null = null;
  private worker: Worker | null = null;
  private workerReady: Promise<void> | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly loadedRoutes = new Set<string>();
  private readonly routeLoads = new Map<string, Promise<string>>();
  // The files behind each loaded route, so a fresh worker can be given back what the old one held.
  private readonly routeFiles = new Map<string, PairFiles[]>();
  // Route loads run one at a time: one of them may replace the worker the others are loading into.
  private loadLock: Promise<unknown> = Promise.resolve();
  private queue: Promise<unknown> = Promise.resolve();
  // The refresh interval is a setting, and the host cannot read settings on Chrome, so each request
  // brings the current value with it.
  private catalogMaxAgeMs = DEFAULT_CATALOG_MAX_AGE_MS;
  private idleMs = DEFAULT_ENGINE_IDLE_MS;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  // How many requests are being served right now. The engine is never taken down while this is
  // above zero: the first translation of a session downloads, verifies, decompresses and loads tens
  // of megabytes, which takes far longer than the idle timeout, and tearing that down mid-flight
  // used to leave the host permanently stuck.
  private busy = 0;

  async handle(request: EngineRequest): Promise<unknown> {
    // Which catalog records count depends on the platform and on whether the user asked for the
    // prerelease models, and the request is the only place that answer can come from here.
    const environment = catalogEnvironment(
      typeof navigator === "undefined" ? "" : navigator.userAgent,
      request.experimental === true
    );
    if (typeof request.catalogMaxAgeMs === "number" && request.catalogMaxAgeMs > 0) {
      this.catalogMaxAgeMs = request.catalogMaxAgeMs;
    }
    if (typeof request.idleMs === "number" && request.idleMs > 0) this.idleMs = request.idleMs;
    // Set or cleared on every request, for the same reason: the host cannot read settings.
    this.store.setMirror(request.mirror ?? null);
    this.busy++;
    try {
      return await this.dispatch(request, environment);
    } finally {
      this.busy--;
      this.keepAlive();
    }
  }

  private async dispatch(request: EngineRequest, environment: CatalogEnvironment): Promise<unknown> {
    if (request.type === "translate") return this.translatePrepared(request, environment);
    // Everything a page translation asks for goes to Chrome's engine when it is selected, and none
    // of it may touch the catalog or the model hosts. Managing Bergamot's own models from the
    // options page still goes to Bergamot, ensure-route included (its only caller is that page's
    // Download button): that is the user asking for Mozilla's files by name.
    if (request.engine === "chrome") {
      switch (request.type) {
        case "route-status":
          return this.chrome.routeStatus(request.sourceLanguage, request.targetLanguage);
        case "models-list":
          return this.modelsList(environment, true);
        default:
          break;
      }
    }
    // The same for a LibreTranslate server: the pair and the language lists are the server's.
    // Bergamot's installed models stay listed, since the options page still manages them.
    if (request.engine === "libretranslate" && request.libre) {
      switch (request.type) {
        case "route-status":
          return this.libre.routeStatus(request.libre, request.sourceLanguage, request.targetLanguage);
        case "models-list":
          return { ...(await this.modelsList(environment, true)), ...(await this.libre.coverage(request.libre)) };
        default:
          break;
      }
    }
    switch (request.type) {
      case "ping": {
        // With the engine up, how big its heap has grown: the memory smoke reads this.
        const status = this.worker ? ((await this.call({ type: "status", id: 0 })) as { heapBytes?: number }) : null;
        return { alive: true, engineLoaded: this.worker !== null, heapBytes: status?.heapBytes ?? 0 };
      }
      case "ensure-route":
        return { routeKey: await this.ensureRoute(request.sourceLanguage, request.targetLanguage, environment) };
      case "route-status":
        return this.routeStatus(request.sourceLanguage, request.targetLanguage, environment);
      case "models-list":
        return this.modelsList(environment);
      case "models-downloads":
        return { downloads: this.store.activeDownloads() };
      case "models-cancel":
        return { cancelled: await this.store.cancel(request.pairKey) };
      case "models-reset-source": {
        await this.store.resetSource();
        return { byteSource: await this.store.activeSource() };
      }
      case "models-delete":
        return { deleted: await this.deletePair(request.pairKey) };
      case "catalog-refresh": {
        const catalog = await this.store.getCatalog({ maxAgeMs: 0, force: true });
        return { fetchedAt: catalog?.fetchedAt ?? null, error: this.store.catalogError };
      }
      case "chrome-pack": {
        const key = `${request.sourceLanguage}->${request.targetLanguage}`;
        const download = this.chrome.claimPack(request.sourceLanguage, request.targetLanguage, (fraction) =>
          this.broadcast({ pairKey: key, phase: "pack", file: null, loadedBytes: fraction, totalBytes: 1 })
        );
        if (!download) return { claimed: false };
        // This document owns the download now and stays open until it is over, whether or not the
        // page's first batch has arrived to keep it busy.
        this.busy++;
        void download
          .catch(() => undefined)
          .finally(() => {
            this.busy--;
            this.keepAlive();
          });
        return { claimed: true };
      }
    }
  }

  // Every page translation, whichever engine does it: the text goes out cleaned (text-prep.ts) and
  // comes back with the page's own leading and trailing whitespace.
  private async translatePrepared(
    request: Extract<EngineRequest, { type: "translate" }>,
    environment: CatalogEnvironment
  ): Promise<{ fragments: string[]; inferenceMs: number; notice?: string }> {
    const prepared = request.fragments.map((fragment) => prepareForEngine(fragment, request.sourceLanguage));
    // A block with nothing left once its edges are set aside is sent to neither engine: Bergamot's
    // decoder crashes on empty input, and an empty answer is how the renderer knows to leave a
    // block alone. Its slot comes back empty whichever engine is selected.
    const slots = prepared.flatMap((entry, index) => (entry.core ? [index] : []));
    const texts = slots.map((slot) => prepared[slot]!.core);
    const fragments = new Array<string>(prepared.length).fill("");
    if (texts.length === 0) return { fragments, inferenceMs: 0 };
    const result =
      request.engine === "chrome"
        ? await this.chrome.translate(request.sourceLanguage, request.targetLanguage, texts)
        : request.engine === "libretranslate" && request.libre
          ? await this.libre.translate(request.libre, request.sourceLanguage, request.targetLanguage, texts)
          : await this.translate(request.sourceLanguage, request.targetLanguage, texts, environment);
    slots.forEach((slot, position) => {
      fragments[slot] = restoreEdges(result.fragments[position] ?? "", prepared[slot]!);
    });
    return { ...result, fragments };
  }

  async translate(
    sourceLanguage: string,
    targetLanguage: string,
    fragments: string[],
    environment?: CatalogEnvironment
  ) {
    // One request at a time: Bergamot blocks the worker thread for the whole batch. A batch that
    // dies with the worker is tried once more on the restarted one; Bergamot aborts the whole
    // service on a parse error it cannot recover from, and one bad block should not end the page.
    // The budget is per batch, not per host: the third block on a page deserves the same chance to
    // recover as the first.
    const run = this.queue.then(async () => {
      let restarts = 0;
      let reloaded = false;
      for (;;) {
        let workerBefore = this.worker;
        try {
          const routeKey = await this.ensureRoute(sourceLanguage, targetLanguage, environment);
          // A worker replaced on purpose to build a model is not a death. One replaced from here on
          // is: a route load from the settings page can start a fresh worker while this batch runs.
          workerBefore = this.worker;
          try {
            return await this.call({ type: "translate", id: 0, routeKey, fragments, html: true });
          } catch (error) {
            // The worker let a model of this route go after it was checked: the settings page's
            // Download made room for its own pair. The route is loaded again, once.
            if (reloaded || !/is not loaded/.test(error instanceof Error ? error.message : String(error))) throw error;
            reloaded = true;
            this.loadedRoutes.delete(routeKey);
            continue;
          }
        } catch (error) {
          // Only a worker that actually died is worth restarting for. A missing model or an
          // unsupported processor fails the same way however many times it is asked.
          const workerDied = workerBefore !== null && this.worker !== workerBefore;
          if (!workerDied || restarts >= MAX_RESTARTS) throw error;
          restarts++;
        }
      }
    });
    this.queue = run.catch(() => undefined);
    return run as Promise<{ fragments: string[]; inferenceMs: number }>;
  }

  // Hold the engine open while work is arriving, and let it go when it stops. A timer that fires
  // while something is still in flight arms itself again rather than pulling the floor out.
  private keepAlive(): void {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.busy > 0) {
        this.keepAlive();
        return;
      }
      void this.shutdown();
    }, this.idleMs);
  }

  // Drop the worker, its models, and on Chrome the offscreen document that exists only to host it.
  // Nothing is cached in memory that a later request cannot rebuild from the model store.
  async shutdown(): Promise<void> {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.stopWorker("The translation engine was shut down");
    this.chrome.release();
    this.libre.forget();
    this.routeLoads.clear();
    this.routeFiles.clear();
    this.loadLock = Promise.resolve();
    this.queue = Promise.resolve();
    // On Chrome the host runs inside an offscreen document that would otherwise live until the
    // browser exits. That document has no access to chrome.offscreen (only chrome.runtime), so it
    // closes itself: offscreen.ts passes window.close as this hook. Firefox needs none of it.
    this.onIdle?.();
  }

  async routeStatus(
    sourceLanguage: string,
    targetLanguage: string,
    environment?: CatalogEnvironment
  ): Promise<RouteStatus> {
    const catalog = await this.store.getCatalog({ maxAgeMs: this.catalogMaxAgeMs });
    const base: RouteStatus = {
      sourceLanguage,
      targetLanguage,
      hops: null,
      installed: false,
      downloadBytes: 0,
      catalogAgeMs: catalog ? Date.now() - catalog.fetchedAt : null,
      catalogError: this.store.catalogError
    };
    if (!catalog) return base;
    const route = await this.plan(catalog.records, sourceLanguage, targetLanguage, environment);
    if (!route) return base;
    const hops: NonNullable<RouteStatus["hops"]> = [];
    let downloadBytes = 0;
    for (const pair of route) {
      const installed = await this.store.isPairInstalled(pair);
      const pairDownload = routeDownloadBytes([pair]);
      if (!installed) downloadBytes += pairDownload;
      hops.push({
        pairKey: pairKey(pair.sourceLanguage, pair.targetLanguage),
        installed,
        downloadBytes: pairDownload,
        bytes: routeBytes([pair])
      });
    }
    const installed = hops.every((hop) => hop.installed);
    // What the reader is about to download is worth a word on how good it is; once it is on disk,
    // they have seen for themselves.
    const quality = installed ? null : await this.routeQuality(route);
    return { ...base, hops, installed, downloadBytes, ...(quality ? { quality } : {}) };
  }

  private async routeQuality(route: PairFiles[]): Promise<HopQuality[] | null> {
    const hops: HopQuality[] = [];
    for (const pair of route) {
      const comet = await this.store.modelScore(pair);
      if (comet === null) return null;
      const key = pairKey(pair.sourceLanguage, pair.targetLanguage);
      hops.push({ pairKey: key, comet, reference: referenceScore(key) });
    }
    return hops;
  }

  // With Chrome's engine selected the catalog is read from disk only, and the processor check does
  // not apply: Bergamot is not what will run.
  async modelsList(environment?: CatalogEnvironment, chrome = false): Promise<ModelsListResponse> {
    const catalog = await this.store.getCatalog({ maxAgeMs: this.catalogMaxAgeMs, offline: chrome });
    const coverage = catalog ? languageCoverage(catalog.records, environment) : { sources: [], targets: [] };
    return {
      installed: await this.store.listInstalled(),
      sources: coverage.sources,
      targets: coverage.targets,
      catalogFetchedAt: catalog?.fetchedAt ?? null,
      catalogError: this.store.catalogError,
      engineLoaded: this.worker !== null,
      engineSupported: chrome || supportsSimd(),
      byteSource: await this.store.activeSource()
    };
  }

  private async deletePair(key: string): Promise<boolean> {
    // Drop any loaded route that used this pair before the bytes disappear underneath it.
    for (const routeKey of [...this.loadedRoutes]) {
      if (routeKey.split("|").includes(key)) {
        await this.call({ type: "unload-route", id: 0, routeKey });
        this.loadedRoutes.delete(routeKey);
      }
    }
    return this.store.deletePair(key);
  }

  // The catalog's route, unless this browser has to download from Mozilla's registry and the
  // registry doesn't list one of its models yet (it trailed the catalog by more than two months for
  // Azerbaijani to English 3.1). Then the newest models it does list, if the catalog has any this
  // browser may use, and otherwise the catalog's route, whose download says what's missing. A route
  // already on disk is never swapped for an older one.
  private async plan(
    records: ModelRecord[],
    sourceLanguage: string,
    targetLanguage: string,
    environment?: CatalogEnvironment
  ): Promise<PairFiles[] | null> {
    const route = planRoute(records, sourceLanguage, targetLanguage, environment);
    if (!route) return null;
    const installed = await Promise.all(route.map((pair) => this.store.isPairInstalled(pair)));
    if (installed.every(Boolean)) return route;
    const held = await this.store.registryModelHashes();
    const listed = (model: ModelRecord) => held?.has(model.decompressedHash ?? "") ?? true;
    if (!held || route.every((pair) => !pair.records.model || listed(pair.records.model))) return route;
    return planRoute(records, sourceLanguage, targetLanguage, environment, listed) ?? route;
  }

  // Resolve a language pair to a loaded worker route, downloading and loading on demand.
  async ensureRoute(
    sourceLanguage: string,
    targetLanguage: string,
    environment?: CatalogEnvironment
  ): Promise<string> {
    if (sourceLanguage === targetLanguage) {
      throw new Error("Source and target language are the same");
    }
    const catalog = await this.store.getCatalog({ maxAgeMs: this.catalogMaxAgeMs });
    if (!catalog) {
      throw new Error(this.store.catalogError ?? "The model catalog could not be loaded");
    }
    const route = await this.plan(catalog.records, sourceLanguage, targetLanguage, environment);
    if (!route) {
      throw new Error(`No model is available for ${sourceLanguage} to ${targetLanguage}`);
    }
    const routeKey = route.map((pair) => pairKey(pair.sourceLanguage, pair.targetLanguage)).join("|");
    if (this.loadedRoutes.has(routeKey)) return routeKey;

    const inFlight = this.routeLoads.get(routeKey);
    if (inFlight) return inFlight;
    const load = this.loadLock
      .then(() => (this.loadedRoutes.has(routeKey) ? routeKey : this.loadRoute(routeKey, route)))
      .finally(() => this.routeLoads.delete(routeKey));
    this.routeLoads.set(routeKey, load);
    this.loadLock = load.catch(() => undefined);
    return load;
  }

  private async loadRoute(routeKey: string, route: PairFiles[]): Promise<string> {
    await this.ensureWorker();
    const keys = route.map((pair) => pairKey(pair.sourceLanguage, pair.targetLanguage));
    const status = (await this.call({ type: "status", id: 0 })) as WorkerStatus;
    // The pinned engine builds a broken model into an instance that has already translated
    // (mozilla/translations issue 1488): it traps, or cuts every sentence into pieces. So a model
    // that has to be built then gets a fresh instance, which first takes back the routes the old one
    // held, as many as fit beside this one, all before anything is translated on it. Going back to
    // the language before then costs nothing. Remove this when the pinned engine has the fix.
    const reload: Array<[string, PairFiles[]]> = [];
    if (status.translated && keys.some((key) => !status.models.includes(key))) {
      let room = status.capacity - keys.length;
      const held = new Set(keys);
      for (const previous of status.recent) {
        const files = this.routeFiles.get(previous);
        if (!files || previous === routeKey) continue;
        const extra = files.map((pair) => pairKey(pair.sourceLanguage, pair.targetLanguage)).filter((key) => !held.has(key));
        if (extra.length > room) continue;
        room -= extra.length;
        for (const key of extra) held.add(key);
        // Least recent first, so the fresh worker's own order of use matches the old one's.
        reload.unshift([previous, files]);
      }
      this.stopWorker("The translation engine was restarted to load another language");
      await this.ensureWorker();
    }
    try {
      for (const [previous, files] of reload) {
        // Best effort: a route that cannot come back is loaded again when a page asks for it.
        await this.sendRoute(previous, files, false).catch(() => undefined);
      }
      await this.sendRoute(routeKey, route, true);
    } finally {
      // The worker makes room before it builds, so a load that failed can still have let other
      // routes go. Its own list is the truth either way.
      await this.syncLoadedRoutes();
    }
    for (const pair of route) {
      this.broadcast({
        pairKey: pairKey(pair.sourceLanguage, pair.targetLanguage),
        phase: "done",
        file: null,
        loadedBytes: 0,
        totalBytes: 0
      });
    }
    return routeKey;
  }

  // Hand the worker one route's model files. `announce` is for the route someone is waiting on; the
  // routes a fresh worker takes back are loaded without a word to the popup.
  private async sendRoute(routeKey: string, route: PairFiles[], announce: boolean): Promise<void> {
    const models: WorkerModelInput[] = [];
    const transfer: ArrayBuffer[] = [];
    for (const pair of route) {
      const key = pairKey(pair.sourceLanguage, pair.targetLanguage);
      const bytes = await this.store.ensurePair(pair, announce ? (event) => this.broadcast(event) : () => undefined);
      if (announce) this.broadcast({ pairKey: key, phase: "load", file: null, loadedBytes: 0, totalBytes: 0 });
      const files = copyForTransfer(bytes, transfer);
      models.push({
        sourceLanguage: pair.sourceLanguage,
        targetLanguage: pair.targetLanguage,
        modelName: (pair.records.model as ModelRecord).name,
        files
      });
    }
    await this.call({ type: "load-route", id: 0, routeKey, models }, transfer);
    this.routeFiles.set(routeKey, route);
  }

  private async syncLoadedRoutes(): Promise<void> {
    this.loadedRoutes.clear();
    try {
      const status = (await this.call({ type: "status", id: 0 })) as WorkerStatus;
      for (const key of status.loaded) this.loadedRoutes.add(key);
    } catch {
      // No worker to ask: nothing counts as loaded, and the next request loads what it needs.
    }
    for (const key of this.routeFiles.keys()) if (!this.loadedRoutes.has(key)) this.routeFiles.delete(key);
  }

  // Throw the worker away with everything it holds. A call still waiting on it has to be told, or
  // its caller waits for an answer that can never come and the queue behind it never moves again.
  private stopWorker(reason: string): void {
    this.worker?.terminate();
    this.worker = null;
    this.workerReady = null;
    this.loadedRoutes.clear();
    const stopped = new Error(reason);
    for (const pending of this.pending.values()) pending.reject(stopped);
    this.pending.clear();
  }

  private ensureWorker(): Promise<void> {
    if (this.workerReady) return this.workerReady;
    if (!supportsSimd()) return Promise.reject(new Error(NO_SIMD_MESSAGE));
    this.workerReady = (async () => {
      const worker = new Worker(api.runtime.getURL("bergamot-worker.js"));
      worker.onmessage = (event: MessageEvent<WorkerResponse>) => this.onWorkerMessage(event.data);
      worker.onerror = (event) => {
        const error = new Error(`Engine worker failed: ${event.message}`);
        for (const pending of this.pending.values()) pending.reject(error);
        this.pending.clear();
        this.worker = null;
        this.workerReady = null;
        this.loadedRoutes.clear();
      };
      this.worker = worker;
      const response = await fetch(api.runtime.getURL("bergamot-translator.wasm"));
      if (!response.ok) {
        throw new Error("The bundled engine binary is missing from the package");
      }
      const wasm = await response.arrayBuffer();
      await this.call({ type: "init", id: 0, wasm }, [wasm]);
    })().catch((error) => {
      this.worker?.terminate();
      this.worker = null;
      this.workerReady = null;
      throw error;
    });
    return this.workerReady;
  }

  private call(request: WorkerRequest, transfer: ArrayBuffer[] = []): Promise<unknown> {
    const worker = this.worker;
    if (!worker) return Promise.reject(new Error("Engine worker is not running"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ ...request, id }, transfer);
    });
  }

  private onWorkerMessage(message: WorkerResponse): void {
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    if (message.ok) {
      pending.resolve(message.result);
    } else if (message.fatal) {
      // A trap is a dead engine even though the worker is still running: stopping it here is what
      // lets `translate` see a death and retry the batch once on a fresh instance.
      this.stopWorker("The translation engine crashed and was restarted");
      pending.reject(new Error(`The translation engine crashed (${message.error})`));
    } else {
      pending.reject(new Error(message.error));
    }
  }

  private broadcast(event: Omit<ProgressEvent, "target" | "type">): void {
    const message: ProgressEvent = { target: UI_TARGET, type: "glossa:progress", ...event };
    // No popup open is the normal case; the rejection is noise.
    api.runtime.sendMessage(message).catch(() => undefined);
  }
}

// Model buffers are handed to the worker by transfer so the host does not hold a second copy.
// The store already returned fresh ArrayBuffers, so they can be moved rather than cloned.
function copyForTransfer(bytes: PairBytes, transfer: ArrayBuffer[]): Partial<Record<ModelFileType, ArrayBuffer>> {
  const out: Partial<Record<ModelFileType, ArrayBuffer>> = {};
  for (const [fileType, buffer] of Object.entries(bytes) as Array<[ModelFileType, ArrayBuffer]>) {
    out[fileType] = buffer;
    transfer.push(buffer);
  }
  return out;
}
