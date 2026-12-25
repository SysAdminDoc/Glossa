import assert from "node:assert/strict";
import { test } from "node:test";
import { LibreEngine } from "../src/engine/libretranslate.ts";

// A fake LibreTranslate server behind fetch. It records every request, so a test can check that
// nothing but the configured host is ever contacted, and it refuses any request over its character
// limit the way a server started with --char-limit does.
type Call = { url: string; method: string; body: Record<string, unknown> | null };
const calls: Call[] = [];
let charLimit = Number.POSITIVE_INFINITY;
(globalThis as Record<string, unknown>).fetch = async (url: string, init: RequestInit = {}) => {
  const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
  calls.push({ url, method: init.method ?? "GET", body });
  const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  if (url.endsWith("/languages")) {
    return json(200, [
      { code: "en", name: "English", targets: ["es", "zh"] },
      { code: "es", name: "Spanish", targets: ["en"] },
      { code: "zh", name: "Chinese", targets: ["en"] }
    ]);
  }
  if (url.endsWith("/translate") && body) {
    if (body["api_key"] !== "secret") return json(403, { error: "Invalid API key" });
    const q = body["q"] as string[];
    const size = q.join("").length;
    if (size > charLimit) return json(400, { error: `Invalid request: request (${size}) exceeds text limit (${charLimit})` });
    return json(200, { translatedText: q.map((text) => `EN[${text}]`) });
  }
  return json(404, { error: "Not Found" });
};

const server = { url: "https://translate.example.org/lt/", apiKey: "secret" };

test("a LibreTranslate server answers routes from its own language list and translates a batch in one request", async () => {
  const engine = new LibreEngine();
  const ready = await engine.routeStatus(server, "es", "en");
  assert.equal(ready.installed, true);
  assert.equal((await engine.routeStatus(server, "es", "fr")).hops, null, "a pair the server lacks has no route");
  assert.equal((await engine.routeStatus(server, "en", "zh-Hans")).installed, true, "zh-Hans maps to an older server's zh");
  assert.deepEqual((await engine.coverage(server)).targets.sort(), ["en", "es", "zh-Hans"]);

  calls.length = 0;
  const result = await engine.translate(server, "es", "en", ['Hola <b data-glossa-id="0">mundo</b>', "Adiós"]);
  assert.deepEqual(result.fragments, ['EN[Hola <b data-glossa-id="0">mundo</b>]', "EN[Adiós]"]);
  assert.equal(calls.length, 1, "the batch went as one request");
  assert.deepEqual(calls[0]?.body, { q: ['Hola <b data-glossa-id="0">mundo</b>', "Adiós"], source: "es", target: "en", format: "html", api_key: "secret" });

  // A batch over the server's limit is asked again block by block; only the block that is too long
  // on its own comes back empty, with the server's reason.
  charLimit = 20;
  const split = await engine.translate(server, "es", "en", ["Hola", "Una frase demasiado larga para el límite", "Adiós"]);
  assert.deepEqual(split.fragments, ["EN[Hola]", "", "EN[Adiós]"]);
  assert.match(split.notice ?? "", /translate\.example\.org: Invalid request/);
  charLimit = Number.POSITIVE_INFINITY;

  // A wrong key fails the request with the server's own words, naming the host.
  await assert.rejects(engine.translate({ ...server, apiKey: "wrong" }, "es", "en", ["Hola"]), /translate\.example\.org: Invalid API key/);
  assert.ok(calls.every((call) => call.url.startsWith(server.url)), `a request left the server: ${calls.map((call) => call.url).join(", ")}`);
});
