import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter, once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createMemoryRouter, MEMORY_WORKSPACE } from "../src/memory-routing.mjs";
import { createBridgeServer, listenBridge } from "../src/server.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "bridge-memory-"));
  const cwd = join(root, "project");
  mkdirSync(cwd);
  const state = new DatabaseSync(join(root, "state_5.sqlite"));
  state.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, model TEXT, cwd TEXT)");
  state.prepare("INSERT INTO threads VALUES (?, ?, ?)").run("owner", "antigravity/gemini-4-neon", cwd);
  for (const name of ["memories", "memories_v2"]) {
    mkdirSync(join(root, name));
    writeFileSync(join(root, name, "memory_summary.md"), "EXISTING_MEMORY");
    const db = new DatabaseSync(join(root, name === "memories" ? "memories_1.sqlite" : "memories_v2_1.sqlite"));
    db.exec("CREATE TABLE jobs (kind TEXT, job_key TEXT, status TEXT, worker_id TEXT)");
    db.exec("INSERT INTO jobs VALUES ('memory_consolidate_global', 'global', 'running', 'owner')");
    db.close();
  }
  t.after(() => { state.close(); rmSync(root, { recursive: true, force: true }); });
  const config = { host: "127.0.0.1", port: 0, cwd, allowedWorkspaceRoots: [cwd],
    codexStatePath: join(root, "state_5.sqlite"), agyPath: "fixture-memory-agy", requestTimeoutSec: 3,
    memoryRouting: { enabled: true } };
  const extraction = { model: "gpt-premium-original", client_metadata: { thread_id: "owner",
    "x-codex-turn-metadata": JSON.stringify({ request_kind: "memory" }) }, input: "Summarize this test." };
  return { root, cwd, state, config, extraction };
}

test("memory routing follows the originating chat on every request, using only lightweight models", async t => {
  const f = fixture(t);
  const router = createMemoryRouter(f.config);
  const metadata = router.identify(f.extraction);
  const first = await router.run(f.extraction, metadata, async p => p);
  assert.equal(first.model, "antigravity/gemini-3.8-flash");
  assert.equal(first.reasoning.effort, "low");
  assert.equal(first.service_tier, "default");
  f.state.exec("UPDATE threads SET model = 'gpt-6.2-sol' WHERE id = 'owner'");
  const second = await router.run(f.extraction, metadata, async p => p);
  assert.equal(second.model, "gpt-6-luna");
  assert.equal(router.identify({ model: "gpt-6.2-sol", input: "memory_consolidation" }), null);
});

for (const version of ["memories", "memories_v2"]) {
  test(`internal ${version} worker resolves its owner and exact memory workspace`, async t => {
    const f = fixture(t);
    const router = createMemoryRouter(f.config);
    const payload = { model: "gpt-premium-original", client_metadata: { thread_id: "ephemeral-worker",
      "x-openai-subagent": "memory_consolidation" }, input: [{ role: "user", content: `Consolidate under ${join(f.root, version)}/` }] };
    const routed = await router.run(payload, router.identify(payload), async p => p);
    assert.equal(routed[MEMORY_WORKSPACE].cwd, join(f.root, version));
    assert.equal(routed[MEMORY_WORKSPACE].codexThreadId, "owner");
  });
}

test("memory routing uses the Codex home saved by the Windows installer", async t => {
  const f = fixture(t);
  f.config.codexHome = f.root;
  delete f.config.codexStatePath;
  const router = createMemoryRouter(f.config);
  const result = await router.run(f.extraction, router.identify(f.extraction), async p => p);
  assert.equal(result.model, "antigravity/gemini-3.8-flash");
});

test("startup extraction waits for the first foreground model before its database record is complete", async t => {
  const f = fixture(t);
  f.state.exec("UPDATE threads SET model = NULL");
  const router = createMemoryRouter(f.config);
  const pending = router.run(f.extraction, router.identify(f.extraction), async p => p);
  router.observe("owner", "antigravity/gemini-4-neon");
  assert.equal((await pending).model, "antigravity/gemini-3.8-flash");
});

for (const source of ["antigravity/gemini-4-neon", "gpt-6.2-sol"]) {
  test(`quota fallback from ${source} preserves the request and avoids repeated quota probes`, async t => {
    const f = fixture(t);
    f.state.prepare("UPDATE threads SET model = ?").run(source);
    const router = createMemoryRouter(f.config);
    const attempts = [];
    const execute = async p => {
      attempts.push(p.model);
      assert.equal(p.input, f.extraction.input);
      if (attempts.length === 1) throw Object.assign(new Error("Individual quota reached"), { status: 429 });
      return p;
    };
    const result = await router.run(f.extraction, router.identify(f.extraction), execute);
    assert.equal(result.model, source.startsWith("antigravity/") ? "gpt-6-luna" : "antigravity/gemini-3.8-flash");
    await router.run(f.extraction, router.identify(f.extraction), execute);
    assert.equal(attempts.length, 3);
    assert.equal(attempts[1], attempts[2]);
  });
}

test("both exhausted providers defer the job without modifying existing memories; other errors do not switch provider", async t => {
  const f = fixture(t);
  const router = createMemoryRouter(f.config);
  await assert.rejects(router.run(f.extraction, router.identify(f.extraction), async () => {
    throw new Error("usage_limit_reached");
  }), { code: "MEMORY_QUOTA" });
  assert.equal(readFileSync(join(f.root, "memories", "memory_summary.md"), "utf8"), "EXISTING_MEMORY");
  let calls = 0;
  const fresh = createMemoryRouter(f.config);
  await assert.rejects(fresh.run(f.extraction, fresh.identify(f.extraction), async () => {
    calls++; throw new Error("Invalid JSON schema");
  }), /Invalid JSON schema/);
  assert.equal(calls, 1);
});

async function integration(t) {
  const f = fixture(t);
  const captured = { agy: [], native: [], agyQuota: false, nativeQuota: false, sseQuota: false };
  const realSpawn = childProcess.spawn;
  t.mock.method(childProcess, "spawn", (exe, args, options) => {
    if (exe !== "fixture-memory-agy") return realSpawn(exe, args, options);
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => true;
    child.stdin = new Writable({ write(data, encoding, callback) {
      const schema = JSON.parse(args[args.indexOf("--json-schema") + 1]);
      captured.agy.push({ model: args[args.indexOf("--model") + 1], schema, cwd: options.cwd });
      const output = schema.properties.rollout_summary
        ? { rollout_summary: "SUMMARY", rollout_slug: "summary", ...(schema.properties.raw_memory ? { raw_memory: "MEMORY" } : {}) }
        : { message: "MEMORY_AGY_OK", tool_calls: [] };
      queueMicrotask(() => child.stdout.write(JSON.stringify({ event: "result", result: captured.agyQuota
        ? { status: "ERROR", error: "Individual quota reached" }
        : { status: "SUCCESS", structured_output: output } }) + "\n"));
      callback();
    } });
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const upstream = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks)); captured.native.push(payload);
    if (captured.nativeQuota) {
      res.writeHead(captured.sseQuota ? 200 : 429, { "content-type": captured.sseQuota ? "text/event-stream" : "application/json" });
      const error = { code: "usage_limit_reached", message: "Usage limit reached" };
      res.end(captured.sseQuota ? `data: ${JSON.stringify({ type: "error", error })}\n\n` : JSON.stringify({ error }));
      return;
    }
    const response = { id: `resp_native_${captured.native.length}`, model: payload.model, status: "completed",
      output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "MEMORY_NATIVE_OK" }] }], output_text: "MEMORY_NATIVE_OK" };
    res.writeHead(200); // The live Codex backend omits Content-Type on successful SSE.
    res.end(`data: ${JSON.stringify({ type: "response.created", response: { ...response, status: "in_progress" } })}\n\ndata: ${JSON.stringify({ type: "response.completed", response })}\n\ndata: [DONE]\n\n`);
  });
  upstream.listen(0, "127.0.0.1"); await once(upstream, "listening");
  f.config.nativeBaseUrl = `http://127.0.0.1:${upstream.address().port}/v1`;
  const server = createBridgeServer(f.config, [{ id: "gemini-3.8-flash-low", displayName: "Flash (Low)" }]);
  await listenBridge(server, f.config);
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); await new Promise(r => upstream.close(r)); });
  return { ...f, captured, server, url: `http://127.0.0.1:${server.address().port}`, headers: { "content-type": "application/json", authorization: "Bearer test" } };
}

for (const version of [1, 2]) {
  test(`HTTP extraction preserves the native v${version} JSON contract on Gemini`, async t => {
    const f = await integration(t);
    const properties = { rollout_summary: { type: "string" }, rollout_slug: { type: "string" }, ...(version === 1 ? { raw_memory: { type: "string" } } : {}) };
    const schema = { type: "object", properties, required: Object.keys(properties), additionalProperties: false };
    const res = await fetch(f.url + "/v1/responses", { method: "POST", headers: f.headers,
      body: JSON.stringify({ ...f.extraction, text: { format: { type: "json_schema", name: "memory", strict: true, schema } } }) });
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.deepEqual(JSON.parse(body.output_text), { rollout_summary: "SUMMARY", rollout_slug: "summary", ...(version === 1 ? { raw_memory: "MEMORY" } : {}) });
    assert.deepEqual(f.captured.agy[0].schema, schema);
    assert.equal(f.captured.native.length, 0);
  });
}

test("WebSocket memory quota fallback publishes one complete response and uses GPT Luna", { timeout: 5_000 }, async t => {
  const f = await integration(t);
  f.captured.agyQuota = true;
  const client = new WebSocket(f.url.replace("http:", "ws:") + "/v1/responses", { headers: { authorization: "Bearer test" } });
  t.after(() => client.close());
  await once(client, "open");
  const events = [];
  const completed = new Promise((resolve, reject) => {
    client.addEventListener("message", e => { const event = JSON.parse(e.data); events.push(event); if (event.type === "response.completed") resolve(event.response); if (event.type === "error") reject(new Error(JSON.stringify(event))); });
  });
  client.send(JSON.stringify({ ...f.extraction, type: "response.create" }));
  const response = await completed;
  client.close(); await once(client, "close");
  assert.equal(response.model, "gpt-6-luna");
  assert.equal(events.filter(e => e.type === "response.created").length, 1);
  assert.equal(f.captured.native[0].reasoning.effort, "low");
});

test("HTTP native SSE quota errors fall back to Flash in the correct consolidation workspace", async t => {
  const f = await integration(t);
  f.state.exec("UPDATE threads SET model = 'gpt-6.2-sol'");
  f.captured.nativeQuota = true; f.captured.sseQuota = true;
  const payload = { model: "gpt-premium-original", client_metadata: { thread_id: "hidden", "x-openai-subagent": "memory_consolidation" },
    input: `Consolidate under ${join(f.root, "memories_v2")}/` };
  const res = await fetch(f.url + "/v1/responses", { method: "POST", headers: f.headers, body: JSON.stringify(payload) });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.output_text, "MEMORY_AGY_OK");
  assert.equal(f.captured.native[0].model, "gpt-6-luna");
  assert.equal(f.captured.agy[0].cwd, join(f.root, "memories_v2"));
  assert.ok(existsSync(join(f.root, "memories_v2", "memory_summary.md")));
});
