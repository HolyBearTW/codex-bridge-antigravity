import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

for (const existing of [false, true]) {
  test(`Windows setup enables memory routing and preserves ${existing ? "existing" : "new"} Codex settings`, { skip: process.platform !== "win32" }, async t => {
    const root = mkdtempSync(join(tmpdir(), "bridge-release-setup-"));
    const runtime = join(root, "runtime");
    const workspace = join(root, "workspace");
    const codex = join(root, "codex");
    mkdirSync(join(runtime, "bin"), { recursive: true });
    mkdirSync(workspace); mkdirSync(codex);
    cpSync(new URL("../src", import.meta.url), join(runtime, "src"), { recursive: true });
    cpSync(new URL("../package.json", import.meta.url), join(runtime, "package.json"));
    writeFileSync(join(runtime, "bin", "bridge-service.exe"), "fixture-only");
    if (existing) writeFileSync(join(codex, "config.toml"), 'model = "gpt-original"\n[features]\nmulti_agent = true\n[memories]\nuse_memories = false\n[projects."example"]\ntrust_level = "trusted"\n');
    const bootstrap = join(root, "bootstrap.mjs");
    writeFileSync(bootstrap, `import cp from 'node:child_process';
import {EventEmitter} from 'node:events'; import {PassThrough} from 'node:stream'; import {syncBuiltinESMExports} from 'node:module';
cp.spawnSync=()=>({status:0,stdout:'registered',stderr:''});
cp.spawn=()=>{const p=new EventEmitter();p.stdout=new PassThrough();p.stderr=new PassThrough();p.kill=()=>{};queueMicrotask(()=>{p.stdout.write('gemini-3.8-flash-low  Gemini 3.8 Flash (Low)\\n');p.emit('close',0);});return p;};
syncBuiltinESMExports();`);
    const health = createServer((req, res) => res.end(JSON.stringify({ ok: true, service: "codex-bridge-antigravity", agy_workspace_ok: true, model_count: 1, cwd: workspace })));
    health.listen(0, "127.0.0.1"); await once(health, "listening");
    t.after(async () => { await new Promise(r => health.close(r)); rmSync(root, { recursive: true, force: true }); });
    const child = spawn(process.execPath, ["--import", pathToFileURL(bootstrap).href, join(runtime, "src", "cli.mjs"), "setup", "--cwd", workspace,
      "--port", String(health.address().port), "--agy-path", "fixture-agy", "--memory-routing"], {
      cwd: runtime, windowsHide: true, env: { ...process.env, CODEX_HOME: codex, CODEX_ANTIGRAVITY_HOME: join(root, "bridge") }, stdio: ["ignore", "pipe", "pipe"],
    });
    let output = ""; child.stdout.on("data", c => { output += c; }); child.stderr.on("data", c => { output += c; });
    const [code] = await once(child, "close");
    assert.equal(code, 0, output);
    const config = JSON.parse(readFileSync(join(root, "bridge", "config.json"), "utf8"));
    assert.deepEqual(config.allowedWorkspaceRoots, [workspace]);
    assert.equal(config.codexHome, codex);
    assert.equal(config.memoryRouting.geminiModel, "antigravity/gemini-3.8-flash");
    const toml = readFileSync(join(codex, "config.toml"), "utf8");
    assert.match(toml, /\[features\][^[]*memories = true/s);
    assert.match(toml, /\[memories\][^[]*extract_model = "gpt-6-luna"/s);
    assert.match(toml, /consolidation_model = "gpt-6-luna"/);
    assert.match(toml, /generate_memories = true/);
    assert.equal(toml.match(/^\[memories\]$/gm).length, 1);
    if (existing) {
      assert.match(toml, /model = "gpt-original"/);
      assert.match(toml, /multi_agent = true/);
      assert.match(toml, /trust_level = "trusted"/);
    }
  });
}
