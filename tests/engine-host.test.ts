import assert from "node:assert/strict";
import { test } from "node:test";

// The engine host owns a Web Worker it cannot see inside. These tests give it a fake one so the
// parts that matter without WebAssembly can be exercised: what happens when the worker dies mid
// batch, and what the host holds on to afterwards.

interface FakeRequest {
  type: string;
  id: number;
  routeKey?: string;
  fragments?: string[];
  models?: Array<{ sourceLanguage: string; targetLanguage: string }>;
}

const workers: FakeWorker[] = [];
// Set to make every worker, including replacements, die on a translate.
let crashEveryWorker = false;

// How long the fake worker takes to answer. Zero keeps the fast tests fast; a test that needs a
// call to still be in flight when something else happens sets it.
let answerDelayMs = 0;

// Routes the next translate finds gone, and whether loads fail.
const forgottenRoutes = new Set<string>();
let failLoads = false;
// How many translates, on any worker, answer with a WebAssembly trap.
let trapsLeft = 0;

class FakeWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  readonly seen: FakeRequest[] = [];
  terminated = false;
  // Set to make the next translate look like a worker that aborted instead of answering.
  crashOnTranslate = false;
  // What a real worker keeps: the models it built, its routes in order of use, and whether it has
  // translated anything yet.
  readonly models = new Set<string>();
  readonly routes: string[] = [];
  translated = false;

  constructor() {
    workers.push(this);
  }

  postMessage(message: FakeRequest): void {
    this.seen.push(message);
    const deliver = () => {
      if (message.type === "translate" && (this.crashOnTranslate || crashEveryWorker)) {
        this.onerror?.({ message: "simulated abort" });
        return;
      }
      // A route the worker let go without the host being told: another load made room.
      if (message.type === "translate" && forgottenRoutes.delete(message.routeKey ?? "")) {
        this.onmessage?.({ data: { id: message.id, ok: false, error: `Error: Route ${message.routeKey} is not loaded` } });
        return;
      }
      if (message.type === "translate" && trapsLeft > 0) {
        trapsLeft--;
        this.onmessage?.({ data: { id: message.id, ok: false, error: "RuntimeError: memory access out of bounds", fatal: true } });
        return;
      }
      if (message.type === "load-route" && failLoads) {
        this.onmessage?.({ data: { id: message.id, ok: false, error: "Error: Marian could not read the model" } });
        return;
      }
      if (message.type === "load-route") {
        for (const model of message.models ?? []) this.models.add(`${model.sourceLanguage}->${model.targetLanguage}`);
        this.use(message.routeKey ?? "");
      }
      if (message.type === "translate") {
        this.translated = true;
        this.use(message.routeKey ?? "");
      }
      const result =
        message.type === "status"
          ? { loaded: [...this.routes], models: [...this.models], translated: this.translated, recent: [...this.routes].reverse(), capacity: 3 }
          : message.type === "translate"
            ? { fragments: (message.fragments ?? []).map((f) => `EN(${f})`), inferenceMs: 1 }
            : {};
      this.onmessage?.({ data: { id: message.id, ok: true, result } });
    };
    if (answerDelayMs > 0) setTimeout(deliver, answerDelayMs);
    else queueMicrotask(deliver);
  }

  terminate(): void {
    this.terminated = true;
  }

  private use(routeKey: string): void {
    const at = this.routes.indexOf(routeKey);
    if (at >= 0) this.routes.splice(at, 1);
    this.routes.push(routeKey);
  }
}

const globals = globalThis as Record<string, unknown>;
globals.Worker = FakeWorker;
globals.chrome = {
  runtime: {
    getURL: (path: string) => `chrome-extension://test/${path}`,
    sendMessage: () => Promise.resolve(undefined)
  }
};
globals.fetch = () => Promise.resolve({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) });
// esbuild substitutes this in a real build; Node's type stripping does not, so the test provides it.
globals.__GLOSSA_HAS_OFFSCREEN__ = true;

const { EngineHost, NO_SIMD_MESSAGE, supportsSimd } = await import("../src/engine/engine-host.ts");

function record(fileType: string, source: string, target: string) {
  return {
    id: `${fileType}-${source}${target}`,
    name: `${fileType}.${source}${target}.bin`,
    version: "3.0",
    fileType,
    sourceLanguage: source,
    targetLanguage: target,
    attachment: { hash: "0".repeat(64), size: 10, filename: "x.zst", location: "x", mimetype: "application/zstd" },
    decompressedHash: "1".repeat(64),
    decompressedSize: 20
  };
}

// The store is the only part that talks to the network and to Cache storage. Everything it would
// have fetched is answered here, so the tests stay about the host.
function fakeStore(host: { store: Record<string, unknown> }): void {
  host.store["getCatalog"] = async () => ({
    fetchedAt: Date.now(),
    records: [record("model", "es", "en"), record("vocab", "es", "en")]
  });
  host.store["ensurePair"] = async () => ({ model: new ArrayBuffer(4), vocab: new ArrayBuffer(4) });
  host.store["isPairInstalled"] = async () => true;
  host.store["listInstalled"] = async () => [];
  host.store["activeSource"] = async () => "mozilla-cdn";
}

test("the SIMD probe actually tests SIMD", async () => {
  assert.equal(supportsSimd(), true);
  assert.match(NO_SIMD_MESSAGE, /SIMD/);
  // A module without a v128 in it would validate on any engine, so the probe has to be shown to
  // depend on the SIMD opcode: corrupting that one instruction must make it invalid.
  const { SIMD_PROBE } = await import("../src/engine/engine-host.ts");
  const prefix = SIMD_PROBE.indexOf(0xfd);
  assert.ok(prefix > 0, "the probe carries no SIMD opcode prefix");
  assert.equal(SIMD_PROBE[prefix + 1], 0x0c, "the opcode after the prefix is not v128.const");
  assert.ok(SIMD_PROBE.includes(0x7b), "the probe does not return a v128");
  // Take one byte out of the sixteen the v128 constant needs. That only breaks a module the engine
  // is really parsing as SIMD, which is what makes this a probe rather than a formality.
  const short = Uint8Array.from([...SIMD_PROBE.subarray(0, prefix + 2), ...SIMD_PROBE.subarray(prefix + 3)]);
  assert.equal(WebAssembly.validate(short), false, "the probe validates with a malformed v128 constant");
});

test("a translation goes to the worker and comes back", async () => {
  workers.length = 0;
  const host = new EngineHost();
  fakeStore(host as unknown as { store: Record<string, unknown> });
  const result = (await host.translate("es", "en", ["Hola"])) as { fragments: string[] };
  assert.deepEqual(result.fragments, ["EN(Hola)"]);
  assert.equal(workers.length, 1);
  await host.shutdown();
});

test("a worker that dies mid batch is replaced and the batch is finished", async () => {
  workers.length = 0;
  const host = new EngineHost();
  fakeStore(host as unknown as { store: Record<string, unknown> });
  // Warm the engine, then arrange for the next translate to abort the worker.
  await host.translate("es", "en", ["uno"]);
  workers[0]!.crashOnTranslate = true;
  const result = (await host.translate("es", "en", ["dos"])) as { fragments: string[] };
  assert.deepEqual(result.fragments, ["EN(dos)"], "the retry did not produce a translation");
  assert.equal(workers.length, 2, "the host did not start a replacement worker");
  assert.equal(workers[1]?.seen.some((request) => request.type === "translate"), true, "the replacement worker was never asked to translate");
  await host.shutdown();
});

test("a second death on the same batch is reported rather than retried forever", async () => {
  workers.length = 0;
  const host = new EngineHost();
  fakeStore(host as unknown as { store: Record<string, unknown> });
  await host.translate("es", "en", ["uno"]);
  crashEveryWorker = true;
  try {
    await assert.rejects(host.translate("es", "en", ["dos"]), /abort/i);
    // One warm worker, one replacement, and no more: a dead engine is reported, not looped on.
    assert.equal(workers.length, 2, `expected one retry, ${workers.length} workers were started`);
  } finally {
    crashEveryWorker = false;
    await host.shutdown();
  }
});

test("shutdown lets go of the worker and tells its host page to close", async () => {
  workers.length = 0;
  const host = new EngineHost();
  fakeStore(host as unknown as { store: Record<string, unknown> });
  let closed = 0;
  host.onIdle = () => {
    closed++;
  };
  await host.translate("es", "en", ["Hola"]);
  await host.shutdown();
  assert.equal(workers[0]?.terminated, true, "the worker was left running");
  assert.equal(closed, 1, "the host page was not asked to close");
  // A translation after a shutdown starts a fresh worker rather than failing.
  const again = (await host.translate("es", "en", ["otra vez"])) as { fragments: string[] };
  assert.deepEqual(again.fragments, ["EN(otra vez)"]);
  assert.equal(workers.length, 2);
  await host.shutdown();
});

test("a shutdown while a call is in flight fails that call instead of hanging on it", async () => {
  workers.length = 0;
  answerDelayMs = 50;
  const host = new EngineHost();
  fakeStore(host as unknown as { store: Record<string, unknown> });
  try {
    const inFlight = host.translate("es", "en", ["uno"]);
    // Something else tears the engine down while the worker is still thinking.
    await new Promise((resolve) => setTimeout(resolve, 10));
    await host.shutdown();
    await assert.rejects(inFlight, /shut down/i, "the in-flight call never settled");

    // And the host still works afterwards rather than being stuck behind a promise that never ends.
    answerDelayMs = 0;
    const after = (await host.translate("es", "en", ["dos"])) as { fragments: string[] };
    assert.deepEqual(after.fragments, ["EN(dos)"], "the host was left unusable by the shutdown");
  } finally {
    answerDelayMs = 0;
    await host.shutdown();
  }
});

test("a route that was being loaded when the engine stopped can be loaded again", async () => {
  workers.length = 0;
  answerDelayMs = 50;
  const host = new EngineHost();
  fakeStore(host as unknown as { store: Record<string, unknown> });
  try {
    const first = host.translate("es", "en", ["uno"]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await host.shutdown();
    await assert.rejects(first, /shut down/i);
    answerDelayMs = 0;
    const key = await host.ensureRoute("es", "en");
    assert.equal(key, "es->en", "the route stayed stuck on the interrupted load");
  } finally {
    answerDelayMs = 0;
    await host.shutdown();
  }
});

test("the second worker death on the same page is recovered too", async () => {
  workers.length = 0;
  const host = new EngineHost();
  fakeStore(host as unknown as { store: Record<string, unknown> });
  try {
    await host.translate("es", "en", ["bloque uno"]);
    // First abort, first recovery.
    workers[workers.length - 1]!.crashOnTranslate = true;
    assert.deepEqual(((await host.translate("es", "en", ["bloque dos"])) as { fragments: string[] }).fragments, [
      "EN(bloque dos)"
    ]);
    // Later on the same page, the engine dies again. The retry budget is per batch, so this one
    // recovers as well rather than abandoning the rest of the page.
    workers[workers.length - 1]!.crashOnTranslate = true;
    const third = (await host.translate("es", "en", ["bloque tres"])) as { fragments: string[] };
    assert.deepEqual(third.fragments, ["EN(bloque tres)"], "the second abort on the page was not recovered");
  } finally {
    await host.shutdown();
  }
});

test("a failure that is not the worker dying does not spend the retry budget", async () => {
  workers.length = 0;
  const host = new EngineHost();
  fakeStore(host as unknown as { store: Record<string, unknown> });
  const store = host.store as unknown as Record<string, unknown>;
  const goodCatalog = store["getCatalog"];
  store["getCatalog"] = async () => {
    throw new Error("offline");
  };
  try {
    await assert.rejects(host.translate("es", "en", ["uno"]), /offline/);
    assert.equal(workers.length, 0, "a catalog failure should not have started a worker");
    store["getCatalog"] = goodCatalog;
    // The budget is intact: a real abort right after still recovers.
    await host.translate("es", "en", ["dos"]);
    workers[workers.length - 1]!.crashOnTranslate = true;
    const recovered = (await host.translate("es", "en", ["tres"])) as { fragments: string[] };
    assert.deepEqual(recovered.fragments, ["EN(tres)"]);
  } finally {
    await host.shutdown();
  }
});

test("a page translation reaches the engine cleaned and comes back with the page's own edges", async () => {
  workers.length = 0;
  const host = new EngineHost();
  fakeStore(host as unknown as { store: Record<string, unknown> });
  const { ENGINE_TARGET } = await import("../src/shared/messages.ts");
  try {
    const result = (await host.handle({
      target: ENGINE_TARGET,
      type: "translate",
      sourceLanguage: "es",
      targetLanguage: "en",
      fragments: ["  La biblio­teca\n", "\t"]
    })) as { fragments: string[] };
    const asked = workers[0]?.seen.find((request) => request.type === "translate");
    // Cleaned, and the whitespace-only block not sent at all: the real decoder crashes on empty input.
    assert.deepEqual(asked?.fragments, ["La biblioteca"], "the engine was handed the raw text");
    assert.deepEqual(result.fragments, ["  EN(La biblioteca)\n", ""]);
  } finally {
    await host.shutdown();
  }
});

test("a batch whose route was let go under it loads the route again and is translated", async () => {
  workers.length = 0;
  const host = new EngineHost();
  fakeStore(host as unknown as { store: Record<string, unknown> });
  await host.translate("es", "en", ["Hola"]);
  const loadsBefore = workers[0]!.seen.filter((message) => message.type === "load-route").length;
  forgottenRoutes.add("es->en");
  const result = (await host.translate("es", "en", ["Adiós"])) as { fragments: string[] };
  assert.deepEqual(result.fragments, ["EN(Adiós)"]);
  assert.equal(workers[0]!.seen.filter((message) => message.type === "load-route").length, loadsBefore + 1, "the route was not loaded again");
  await host.shutdown();
});

test("a load that fails still reads back which routes the worker kept", async () => {
  workers.length = 0;
  const host = new EngineHost();
  fakeStore(host as unknown as { store: Record<string, unknown> });
  failLoads = true;
  try {
    await assert.rejects(host.translate("es", "en", ["Hola"]), /could not read/);
  } finally {
    failLoads = false;
  }
  const seen = workers[0]!.seen.map((message) => message.type);
  assert.deepEqual(seen.slice(seen.indexOf("load-route")), ["load-route", "status"], "the host did not ask what the failed load left");
  await host.shutdown();
});

test("a model built after a translation gets a fresh worker, which takes back what the old one held", async () => {
  workers.length = 0;
  const host = new EngineHost();
  fakeStore(host as unknown as { store: Record<string, unknown> });
  (host.store as unknown as Record<string, unknown>)["getCatalog"] = async () => ({
    fetchedAt: Date.now(),
    records: [["es", "en"], ["en", "fr"], ["de", "en"]].flatMap(([source, target]) => [
      record("model", source!, target!),
      record("vocab", source!, target!)
    ])
  });
  try {
    // Models built before anything is translated are safe, so Download all stays on one worker.
    await host.ensureRoute("es", "en");
    await host.ensureRoute("es", "fr");
    await host.translate("es", "fr", ["hola"]);
    await host.translate("es", "en", ["hola"]);
    assert.equal(workers.length, 1, "a worker was replaced although no model was built after a translation");
    // de->en has to be built after translations: a fresh worker, given back the old routes first.
    const result = (await host.translate("de", "en", ["hallo"])) as { fragments: string[] };
    assert.deepEqual(result.fragments, ["EN(hallo)"]);
    assert.equal(workers.length, 2, "the model was built into a worker that had already translated");
    assert.ok(workers[0]!.terminated, "the old worker was left running");
    const fresh = workers[1]!.seen.filter((m) => m.type !== "status").map((m) => (m.type === "load-route" ? `load ${m.routeKey}` : m.type));
    assert.deepEqual(fresh, ["init", "load es->en|en->fr", "load es->en", "load de->en", "translate"]);
    // Going back to Spanish costs nothing more.
    await host.translate("es", "fr", ["adiós"]);
    await host.translate("es", "en", ["adiós"]);
    assert.equal(workers.length, 2, "going back to a language the old worker held started another worker");
  } finally {
    await host.shutdown();
  }
});

test("a WebAssembly trap retires the worker, and the batch is translated on a fresh one", async () => {
  workers.length = 0;
  const host = new EngineHost();
  fakeStore(host as unknown as { store: Record<string, unknown> });
  try {
    await host.translate("es", "en", ["uno"]);
    trapsLeft = 1;
    const result = (await host.translate("es", "en", ["dos"])) as { fragments: string[] };
    assert.deepEqual(result.fragments, ["EN(dos)"], "the batch was not retried after the trap");
    assert.equal(workers.length, 2, "the trapped worker kept serving");
    assert.ok(workers[0]!.terminated, "the trapped worker was left running");
    const fresh = workers[1]!.seen.map((m) => m.type);
    assert.ok(fresh.indexOf("load-route") >= 0 && fresh.indexOf("load-route") < fresh.indexOf("translate"), `the fresh worker was not given the route first: ${fresh.join(",")}`);

    // A trap on the retry too: that batch fails in words, and the next one starts clean.
    trapsLeft = 2;
    await assert.rejects(host.translate("es", "en", ["tres"]), /translation engine crashed \(RuntimeError: memory access out of bounds\)/);
    assert.equal(workers.length, 3, "a batch that trapped twice was tried more than twice");
    const after = (await host.translate("es", "en", ["cuatro"])) as { fragments: string[] };
    assert.deepEqual(after.fragments, ["EN(cuatro)"]);
    assert.equal(workers.length, 4, "the batch after a double trap did not get a fresh worker");
  } finally {
    trapsLeft = 0;
    await host.shutdown();
  }
});

test("a model the registry doesn't list yet gives way to the newest one it does, unless the newest is on disk", async () => {
  workers.length = 0;
  const host = new EngineHost();
  fakeStore(host as unknown as { store: Record<string, unknown> });
  const store = host.store as unknown as Record<string, unknown>;
  const versioned = (version: string, hash: string) =>
    ["model", "vocab"].map((fileType) => ({ ...record(fileType, "es", "en"), id: `${fileType}-${version}`, version, decompressedHash: hash }));
  store["getCatalog"] = async () => ({ fetchedAt: Date.now(), records: [...versioned("3.0", "a".repeat(64)), ...versioned("3.1", "b".repeat(64))] });
  store["registryModelHashes"] = async () => new Set(["a".repeat(64)]);
  const fetched: string[] = [];
  store["ensurePair"] = async (pair: { version: string }) => {
    fetched.push(pair.version);
    return { model: new ArrayBuffer(4), vocab: new ArrayBuffer(4) };
  };
  try {
    store["isPairInstalled"] = async () => false;
    await host.ensureRoute("es", "en");
    assert.deepEqual(fetched, ["3.0"], "the version the registry lacks was downloaded");
    await host.shutdown();
    // 3.1 came from somewhere that had it (a mirror, before): it stays.
    store["isPairInstalled"] = async (pair: { version: string }) => pair.version === "3.1";
    await host.ensureRoute("es", "en");
    assert.deepEqual(fetched, ["3.0", "3.1"], "an installed newest model was passed over");
  } finally {
    await host.shutdown();
  }
});
