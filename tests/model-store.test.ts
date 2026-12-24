import assert from "node:assert/strict";
import { test } from "node:test";

// The model store is the only part of Glossa that talks to the network and to persistent storage.
// These tests give it a fake of each: a Cache API that lives in a Map, and a fetch that can be told
// to drop a connection, refuse a range, or answer a 406 the way Mozilla's CDN does to Chrome.

class FakeResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly body: null = null;
  readonly headers: { get(name: string): string | null };
  private readonly bytes: Uint8Array;

  // `declared` is what the server says the body is, which is not always what it delivers: that is
  // exactly what a dropped connection looks like from the client side.
  constructor(bytes: Uint8Array, status = 200, declared = bytes.byteLength) {
    this.bytes = bytes;
    this.status = status;
    this.ok = status >= 200 && status < 300;
    this.headers = { get: (name: string) => (name.toLowerCase() === "content-length" ? String(declared) : null) };
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    return this.bytes.buffer.slice(this.bytes.byteOffset, this.bytes.byteOffset + this.bytes.byteLength) as ArrayBuffer;
  }

  async json(): Promise<unknown> {
    return JSON.parse(new TextDecoder().decode(this.bytes));
  }
}

class FakeCache {
  readonly store = new Map<string, Uint8Array>();

  async match(key: string): Promise<FakeResponse | undefined> {
    const value = this.store.get(key);
    return value ? new FakeResponse(value) : undefined;
  }

  async put(key: string, response: { arrayBuffer(): Promise<ArrayBuffer> }): Promise<void> {
    this.store.set(key, new Uint8Array(await response.arrayBuffer()));
  }

  async delete(key: string): Promise<boolean> {
    return this.store.delete(key);
  }
}

const caches_ = new Map<string, FakeCache>();
const globals = globalThis as Record<string, unknown>;
globals.caches = {
  open: async (name: string) => {
    const existing = caches_.get(name);
    if (existing) return existing;
    const fresh = new FakeCache();
    caches_.set(name, fresh);
    return fresh;
  }
};
// esbuild substitutes this in a real build; Node's type stripping does not.
globals.__GLOSSA_HAS_OFFSCREEN__ = true;
globals.chrome = { runtime: { getURL: (p: string) => p, sendMessage: async () => undefined }, permissions: { contains: async () => true } };
// Response is NOT faked: the store builds real ones to put in the cache, and the decompression
// helpers read their streams. A fake without a body silently decompresses to nothing.

// The file every test downloads: raw bytes, and the gzip of them that the bucket serves.
const PLAIN = new Uint8Array(Array.from({ length: 4096 }, (_, i) => i % 251));
const { gzipSync } = await import("node:zlib");
const GZIPPED = new Uint8Array(gzipSync(PLAIN));
const { createHash } = await import("node:crypto");
const PLAIN_HASH = createHash("sha256").update(PLAIN).digest("hex");
const GZIP_HASH = createHash("sha256").update(GZIPPED).digest("hex");

interface FetchPlan {
  // Number of bytes to deliver before the connection drops, per attempt. undefined means all of it.
  dropAfter?: number[];
  ignoreRange?: boolean;
  calls: Array<{ url: string; range: string | undefined }>;
}

let plan: FetchPlan = { calls: [] };
// When set, any request to Mozilla's attachment CDN answers with this status instead of bytes.
let refuseCdnWith: number | null = null;

// One entry of the bucket's registry: where a model's files are, the hash of the model file, and
// Mozilla's score for it.
function registryEntry(folder: string, modelHash: string, comet22: number) {
  return {
    files: {
      model: { path: `models/${folder}/model.bin.gz`, uncompressedHash: modelHash },
      vocab: { path: `models/${folder}/vocab.bin.gz`, uncompressedHash: modelHash }
    },
    metrics: { "flores200-plus": { comet22 } }
  };
}
const DEFAULT_REGISTRY: Record<string, unknown[]> = { "es-en": [registryEntry("es-en", PLAIN_HASH, 0.8572)] };
// What the registry request answers with. Every fresh store starts from the default.
let registryModels: Record<string, unknown[]> = DEFAULT_REGISTRY;
// Bucket files that are not the one every test downloads, by the end of their address.
const otherFiles = new Map<string, Uint8Array>();

globals.fetch = async (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => {
  const range = init?.headers?.["range"];
  plan.calls.push({ url, range });
  if (init?.signal?.aborted) {
    const error = new Error("aborted");
    error.name = "AbortError";
    throw error;
  }
  if (refuseCdnWith !== null && url.includes("firefox-settings-attachments")) {
    return new FakeResponse(new Uint8Array(), refuseCdnWith);
  }
  if (url.includes("db/models.json")) {
    return new FakeResponse(
      new TextEncoder().encode(
        JSON.stringify({
          baseUrl: "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data",
          models: registryModels
        })
      )
    );
  }
  const attempt = plan.calls.filter((c) => c.url === url).length - 1;
  const dropAfter = plan.dropAfter?.[attempt];
  const start = range && !plan.ignoreRange ? Number(/bytes=(\d+)-/.exec(range)?.[1] ?? 0) : 0;
  const body = [...otherFiles].find(([ending]) => url.endsWith(ending))?.[1] ?? GZIPPED;
  const slice = body.subarray(start, dropAfter === undefined ? undefined : start + dropAfter);
  // A dropped connection: the server promised the rest of the file and delivered part of it.
  const declared = body.byteLength - start;
  return new FakeResponse(slice, start > 0 ? 206 : 200, declared);
};

const { ModelStore } = await import("../src/engine/model-store.ts");

function record(fileType: string, id: string) {
  return {
    id,
    name: `${fileType}.esen.bin`,
    version: "3.0",
    fileType,
    sourceLanguage: "es",
    targetLanguage: "en",
    attachment: {
      hash: GZIP_HASH,
      size: GZIPPED.byteLength,
      filename: `${fileType}.bin.zst`,
      location: `main-workspace/${id}.zst`,
      mimetype: "application/zstd"
    },
    decompressedHash: PLAIN_HASH,
    decompressedSize: PLAIN.byteLength
  };
}

function pair() {
  return {
    sourceLanguage: "es",
    targetLanguage: "en",
    version: "3.0",
    records: { model: record("model", "m1"), vocab: record("vocab", "v1") }
  };
}

// The same two files under another pair's name, the way the catalog spells it.
function pairOf(sourceLanguage: string, targetLanguage: string) {
  const id = `${sourceLanguage}-${targetLanguage}`;
  return {
    sourceLanguage,
    targetLanguage,
    version: "3.0",
    records: {
      model: { ...record("model", `m-${id}`), sourceLanguage, targetLanguage },
      vocab: { ...record("vocab", `v-${id}`), sourceLanguage, targetLanguage }
    }
  };
}

// A store that has not been told anything about the CDN yet, so it tries the CDN first the way a
// fresh install does.
function freshStoreTryingCdn() {
  caches_.clear();
  plan = { calls: [] };
  registryModels = DEFAULT_REGISTRY;
  otherFiles.clear();
  return new ModelStore();
}

function freshStore() {
  caches_.clear();
  plan = { calls: [] };
  registryModels = DEFAULT_REGISTRY;
  otherFiles.clear();
  const store = new ModelStore();
  // Pretend the CDN already refused us, so every test takes the bucket path with its gzip files.
  (store as unknown as { sourceState: unknown }).sourceState = { cdnRefusedAt: Date.now() };
  return store;
}

test("two callers asking for the same pair share one download", async () => {
  const store = freshStore();
  const [a, b] = await Promise.all([
    store.ensurePair(pair() as never, () => undefined),
    store.ensurePair(pair() as never, () => undefined)
  ]);
  assert.ok(a.model && b.model);
  const modelFetches = plan.calls.filter((c) => c.url.endsWith("model.bin.gz")).length;
  assert.equal(modelFetches, 1, `the model file was fetched ${modelFetches} times`);
  assert.equal(await store.isPairInstalled(pair() as never), true);
});

test("a dropped connection resumes from where it stopped instead of starting over", async () => {
  const store = freshStore();
  // The first attempt at each file delivers half and then fails the size check.
  plan.dropAfter = [Math.floor(GZIPPED.byteLength / 2)];
  await store.ensurePair(pair() as never, () => undefined);
  const modelCalls = plan.calls.filter((c) => c.url.endsWith("model.bin.gz"));
  assert.equal(modelCalls.length, 2, "the model file should have been asked for twice");
  assert.equal(modelCalls[0]?.range, undefined, "the first attempt asked for a range");
  assert.equal(
    modelCalls[1]?.range,
    `bytes=${Math.floor(GZIPPED.byteLength / 2)}-`,
    "the retry did not ask for the rest of the file"
  );
  assert.equal(await store.isPairInstalled(pair() as never), true);
});

test("cancelling leaves nothing installed and nothing half-written", async () => {
  const store = freshStore();
  const running = store.ensurePair(pair() as never, () => undefined);
  await store.cancel("es->en");
  await assert.rejects(running, /cancelled/i);
  assert.equal(await store.isPairInstalled(pair() as never), false);
  assert.deepEqual(await store.listInstalled(), []);
  const models = caches_.get("glossa-models-v1");
  const leftovers = [...(models?.store.keys() ?? [])].filter((key) => key.includes("/partial/"));
  assert.deepEqual(leftovers, [], `a cancelled download left ${leftovers.length} partial files behind`);
});

test("a download that cannot fit is refused before it starts", async () => {
  const store = freshStore();
  // navigator is a getter on globalThis in Node, so it has to be redefined rather than assigned.
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { storage: { estimate: async () => ({ quota: 1_000_000, usage: 999_000 }) } }
  });
  try {
    await assert.rejects(store.ensurePair(pair() as never, () => undefined), /free storage/i);
    assert.equal(plan.calls.length, 0, "bytes were requested despite there being no room");
  } finally {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else Reflect.deleteProperty(globalThis, "navigator");
  }
});

test("resetting the byte source sends the next download back to the CDN", async () => {
  const store = freshStore();
  assert.equal(await store.activeSource(), "mozilla-gcs");
  await store.resetSource();
  assert.equal(await store.activeSource(), "mozilla-cdn");
});

test("a CDN that refuses this browser sends the download to the bucket, once", async () => {
  const store = freshStoreTryingCdn();
  // What Mozilla's attachment CDN answers to any user agent containing "Chrome".
  refuseCdnWith = 406;
  try {
    await store.ensurePair(pair() as never, () => undefined);
    const cdnCalls = plan.calls.filter((call) => call.url.includes("firefox-settings-attachments"));
    const bucketCalls = plan.calls.filter((call) => call.url.includes("model.bin.gz") || call.url.includes("vocab.bin.gz"));
    assert.equal(cdnCalls.length, 1, `the CDN was asked ${cdnCalls.length} times after refusing`);
    assert.equal(bucketCalls.length, 2, "both files should have come from the bucket");
    assert.equal(await store.activeSource(), "mozilla-gcs", "the refusal was not remembered");
    assert.equal(await store.isPairInstalled(pair() as never), true);
  } finally {
    refuseCdnWith = null;
  }
});

test("a CDN failure that is not a refusal is reported rather than silently rerouted", async () => {
  const store = freshStoreTryingCdn();
  refuseCdnWith = 500;
  try {
    await assert.rejects(store.ensurePair(pair() as never, () => undefined), /50\d/);
    assert.equal(await store.activeSource(), "mozilla-cdn", "a server error was mistaken for a refusal");
  } finally {
    refuseCdnWith = null;
  }
});

test("a cached file cut short is fetched again instead of reaching the engine", async () => {
  const store = freshStore();
  await store.ensurePair(pair() as never, () => undefined);
  // Damage the cached model the way a truncated entry looks: right key, too few bytes.
  const models = caches_.get("glossa-models-v1");
  const key = [...(models?.store.keys() ?? [])].find((entry) => entry.endsWith("/models/m1"));
  assert.ok(models && key, "the model was not cached");
  models.store.set(key, models.store.get(key)!.subarray(0, 100));
  plan = { calls: [] };
  const bytes = await store.ensurePair(pair() as never, () => undefined);
  assert.equal(bytes.model?.byteLength, PLAIN.byteLength, "the short file reached the engine");
  assert.equal(plan.calls.filter((call) => call.url.endsWith("model.bin.gz")).length, 1, "the short model was not fetched again");
  assert.equal(plan.calls.filter((call) => call.url.endsWith("vocab.bin.gz")).length, 0, "an intact file was fetched again");
  assert.equal(models.store.get(key)?.byteLength, PLAIN.byteLength, "the cache still holds the short file");
});

test("persistent storage is asked for once, when the first file is downloaded", async () => {
  const store = freshStore();
  let asked = 0;
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      storage: {
        persist: async () => {
          asked++;
          return true;
        }
      }
    }
  });
  try {
    await store.ensurePair(pair() as never, () => undefined);
    assert.equal(asked, 1, "the first download did not ask to keep its storage");
    // Everything is cached now: loading it again downloads nothing and asks nothing.
    await store.ensurePair(pair() as never, () => undefined);
    assert.equal(asked, 1);
  } finally {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else Reflect.deleteProperty(globalThis, "navigator");
  }
});

// Rewrites the stored installed-pairs entry for es->en, the way an older build would have left it.
function patchInstalledEntry(patch: Record<string, unknown>): void {
  const meta = caches_.get("glossa-meta-v1");
  const key = "https://store.glossa.invalid/meta/installedPairs";
  const stored = meta?.store.get(key);
  assert.ok(meta && stored, "nothing was installed");
  const manifest = JSON.parse(new TextDecoder().decode(stored)) as Record<string, Record<string, unknown>>;
  manifest["es->en"] = { ...manifest["es->en"], ...patch };
  meta.store.set(key, new TextEncoder().encode(JSON.stringify(manifest)));
}

test("a model installed for another engine major is not installed for this one", async () => {
  const store = freshStore();
  await store.ensurePair(pair() as never, () => undefined);
  assert.equal(await store.isPairInstalled(pair() as never), true);
  patchInstalledEntry({ engineMajor: 5 });
  assert.equal(await store.isPairInstalled(pair() as never), false, "a model from another engine counted as installed");
  assert.deepEqual(await store.listInstalled(), [], "the options page would list it as usable");
  patchInstalledEntry({ engineMajor: 4, modelMajor: 2 });
  assert.equal(await store.isPairInstalled(pair() as never), false, "a model of another model major counted as installed");
});

test("a model installed before entries were stamped counts as this engine's", async () => {
  const store = freshStore();
  await store.ensurePair(pair() as never, () => undefined);
  // JSON drops undefined, so this leaves the entry exactly as a build before the stamps wrote it.
  patchInstalledEntry({ engineMajor: undefined, modelMajor: undefined });
  assert.equal(await store.isPairInstalled(pair() as never), true);
});

test("replacing a pair's files drops the old ones and keeps what is still used", async () => {
  const store = freshStore();
  await store.ensurePair(pair() as never, () => undefined);
  // The same pair with a newer model file: a new record id for the model, the same vocab.
  const newer = pair();
  newer.records.model = record("model", "m2");
  plan = { calls: [] };
  await store.ensurePair(newer as never, () => undefined);
  const keys = [...(caches_.get("glossa-models-v1")?.store.keys() ?? [])];
  assert.ok(!keys.some((entry) => entry.endsWith("/models/m1")), "the old model file stayed in the cache");
  assert.ok(keys.some((entry) => entry.endsWith("/models/m2")), "the new model file was not cached");
  assert.ok(keys.some((entry) => entry.endsWith("/models/v1")), "a file the pair still uses was deleted");
});

test("the score shown before a download is the registry's for the exact model, and a mirror asks Mozilla nothing", async () => {
  const store = freshStore();
  assert.equal(await store.modelScore(pair() as never), 0.8572);
  // Another model under the same pair (the catalog moved on, the registry did not) has no score.
  const other = pair();
  other.records.model = { ...other.records.model, decompressedHash: "0".repeat(64) };
  assert.equal(await store.modelScore(other as never), null);
  const mirrored = freshStore();
  mirrored.setMirror("https://models.example.org/glossa/");
  assert.equal(await mirrored.modelScore(pair() as never), null);
  assert.deepEqual(plan.calls, [], "the store reached Mozilla's registry with a mirror set");
});

// Reported in #1. Mozilla's registry files Chinese under zh and zh_hant where its catalog says
// zh-Hans and zh-Hant, and keeps Bosnian, Croatian and Serbian together under hbs. The model
// file's hash is the same in both, and it is the only thing that has to match.
test("a pair the registry files under another name is found by its model's hash", async () => {
  const store = freshStore();
  registryModels = {
    // A model under the pair's own name that is not the catalog's must not be taken for it.
    "zh-Hans-en": [registryEntry("stale", "1".repeat(64), 0.5)],
    "es-en": [registryEntry("es-en", "2".repeat(64), 0.8572)],
    "zh-en": [registryEntry("zh-en", PLAIN_HASH, 0.8613)]
  };
  const chinese = pairOf("zh-Hans", "en");
  assert.equal(await store.modelScore(chinese as never), 0.8613);
  await store.ensurePair(chinese as never, () => undefined);
  assert.equal(await store.isPairInstalled(chinese as never), true);
  const files = plan.calls.map((call) => call.url).filter((url) => url.endsWith(".bin.gz"));
  assert.deepEqual(
    files.map((url) => url.slice(url.indexOf("models/"))).sort(),
    ["models/zh-en/model.bin.gz", "models/zh-en/vocab.bin.gz"]
  );

  const croatian = freshStore();
  registryModels = { "hbs-en": [registryEntry("hbs-en", PLAIN_HASH, 0.87)] };
  await croatian.ensurePair(pairOf("hr", "en") as never, () => undefined);
  assert.equal(await croatian.isPairInstalled(pairOf("hr", "en") as never), true);
});

test("a model the registry does not hold under any name is refused by the pair's name", async () => {
  const store = freshStore();
  registryModels = { "zh-en": [registryEntry("zh-en", "1".repeat(64), 0.8613)] };
  const chinese = pairOf("zh-Hans", "en");
  await assert.rejects(store.ensurePair(chinese as never, () => undefined), /Mozilla hasn't published the zh-Hans to en model \(3\.0\) for this browser yet\. A model mirror of your own, under Language models in the settings, gets around it\./);
  assert.equal(await store.modelScore(chinese as never), null);
  assert.equal(await store.isPairInstalled(chinese as never), false);
});

// Found while checking #1 in Chromium (2026-12-07). The catalog's English to Chinese 3.0 takes its
// model and vocabularies from one training run and its shortlist from an older run of the same
// pair. Both runs are in the bucket under the same name, and the registry carries a hash for model
// files only, so the shortlist in the model's own entry is simply not the one the catalog means.
test("a file the model's own registry entry does not hold is taken from a sibling run, and still has to match the catalog", async () => {
  const notIt = new Uint8Array(gzipSync(new Uint8Array([1, 2, 3, 4])));
  const runs = { "en-zh": [registryEntry("older-run", "1".repeat(64), 0.8), registryEntry("newer-run", PLAIN_HASH, 0.9)] };
  const chinese = pairOf("en", "zh-Hans");
  const asked = () =>
    plan.calls
      .map((call) => call.url)
      .filter((url) => url.endsWith(".bin.gz"))
      .map((url) => url.slice(url.indexOf("models/")))
      .sort();

  const store = freshStore();
  registryModels = runs;
  otherFiles.set("models/newer-run/vocab.bin.gz", notIt);
  await store.ensurePair(chinese as never, () => undefined);
  assert.equal(await store.isPairInstalled(chinese as never), true);
  // The model is known by its hash and is never looked for anywhere else.
  assert.deepEqual(asked(), ["models/newer-run/model.bin.gz", "models/newer-run/vocab.bin.gz", "models/older-run/vocab.bin.gz"]);

  // With the right file in the model's own entry, which is nearly always, no sibling is asked.
  const usual = freshStore();
  registryModels = runs;
  await usual.ensurePair(chinese as never, () => undefined);
  assert.deepEqual(asked(), ["models/newer-run/model.bin.gz", "models/newer-run/vocab.bin.gz"]);

  // And a file no run holds is refused the way it always was, with nothing installed.
  const nowhere = freshStore();
  registryModels = runs;
  otherFiles.set("models/newer-run/vocab.bin.gz", notIt);
  otherFiles.set("models/older-run/vocab.bin.gz", notIt);
  await assert.rejects(nowhere.ensurePair(chinese as never, () => undefined), /vocab\.esen\.bin failed its hash check after download/);
  assert.equal(await nowhere.isPairInstalled(chinese as never), false);
});
