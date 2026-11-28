import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgyError } from "./agy.mjs";
import { codexConfigPath } from "./config.mjs";
import { itemText } from "./prompt.mjs";

export const MEMORY_WORKSPACE = Symbol("memory-workspace");

// Memory models are independent of the foreground model in Codex. Resolve the
// originating chat at dispatch time, including the internal consolidation worker.
export function createMemoryRouter(config) {
  const settings = config.memoryRouting;
  const blockedUntil = new Map();
  const foregroundModels = new Map();
  const awaitingForeground = new Map();
  let lastRoute;
  return {
    observe(threadId, model) {
      if (!settings?.enabled || !threadId) return;
      foregroundModels.set(threadId, model);
      const waiting = awaitingForeground.get(threadId);
      if (waiting) {
        clearTimeout(waiting.timer);
        awaitingForeground.delete(threadId);
        waiting.resolve();
      }
    },

    identify(payload, headers = {}) {
      if (!settings?.enabled) return null;
      const metadata = payload.client_metadata || {};
      const raw = metadata["x-codex-turn-metadata"] || headers["x-codex-turn-metadata"];
      const turn = raw ? JSON.parse(raw) : {};
      if (turn.request_kind !== "memory" && turn.thread_source !== "memory_consolidation"
        && metadata["x-openai-subagent"] !== "memory_consolidation"
        && headers["x-openai-subagent"] !== "memory_consolidation") return null;
      return { threadId: metadata.thread_id || metadata.session_id,
        stage: turn.request_kind === "memory" ? "extraction" : "consolidation" };
    },

    async run(payload, metadata, execute) {
      const home = config.codexHome || dirname(config.codexStatePath || codexConfigPath());
      let ownerId = metadata.threadId;
      let memoryRoot;
      if (metadata.stage === "consolidation") {
        const firstUser = (Array.isArray(payload.input) ? payload.input : [{ role: "user", content: payload.input }])
          .find(item => item.role === "user");
        const text = itemText(firstUser).replaceAll("\\", "/").toLowerCase();
        const version = ["memories_v2", "memories"].find(name =>
          text.includes(join(home, name).replaceAll("\\", "/").toLowerCase()));
        if (!version) throw new AgyError("無法確認記憶整理的工作目錄，尚未送出模型請求。", "MEMORY_SCOPE");
        memoryRoot = join(home, version);
        const memoryDb = new DatabaseSync(join(home, version === "memories_v2" ? "memories_v2_1.sqlite" : "memories_1.sqlite"), { readOnly: true });
        const job = memoryDb.prepare("SELECT worker_id FROM jobs WHERE kind = 'memory_consolidate_global' AND job_key = 'global' AND status = 'running'").get();
        memoryDb.close();
        ownerId = job?.worker_id;
      }
      const statePath = config.codexStatePath || readdirSync(home)
        .filter(name => /^state_\d+\.sqlite$/.test(name))
        .sort((a, b) => Number(b.match(/\d+/)[0]) - Number(a.match(/\d+/)[0]))
        .map(name => join(home, name))[0];
      if (!ownerId || !statePath || !existsSync(statePath)) {
        throw new AgyError("找不到記憶工作的來源聊天，尚未送出模型請求。", "MEMORY_SOURCE");
      }
      const state = new DatabaseSync(statePath, { readOnly: true });
      let owner = state.prepare("SELECT model, cwd FROM threads WHERE id = ?").get(ownerId);
      state.close();
      if (!owner?.model && !foregroundModels.has(ownerId)) {
        // Codex starts extraction before persisting a new chat's first model.
        // Wait for that foreground dispatch rather than guessing its provider.
        let waiting = awaitingForeground.get(ownerId);
        if (!waiting) {
          let resolve;
          const promise = new Promise(done => { resolve = done; });
          const timer = setTimeout(() => { awaitingForeground.delete(ownerId); resolve(); }, 10_000);
          waiting = { promise, resolve, timer };
          awaitingForeground.set(ownerId, waiting);
        }
        await waiting.promise;
        const updated = new DatabaseSync(statePath, { readOnly: true });
        owner = updated.prepare("SELECT model, cwd FROM threads WHERE id = ?").get(ownerId);
        updated.close();
      }
      const foreground = owner?.model || foregroundModels.get(ownerId);
      if (!foreground || !owner?.cwd) throw new AgyError("來源聊天尚未記錄模型，請稍後重試記憶工作。", "MEMORY_SOURCE");
      const gemini = settings.geminiModel || "antigravity/gemini-3.8-flash";
      const gpt = settings.gptModel || "gpt-6-luna";
      const preferred = foreground.startsWith("antigravity/") ? gemini : gpt;
      const candidates = preferred === gemini ? [gemini, gpt] : [gpt, gemini];
      const cwd = memoryRoot || owner.cwd;
      let quotaError;
      for (const model of candidates) {
        if ((blockedUntil.get(model) || 0) > Date.now()) continue;
        const routed = { ...payload, model, service_tier: "default", reasoning: { ...payload.reasoning, effort: "low" },
          [MEMORY_WORKSPACE]: { cwd, workspaceRoot: cwd, workspaceSource: "codex-memory", codexThreadId: ownerId } };
        try {
          const result = await execute(routed);
          lastRoute = { time: new Date().toISOString(), owner_thread_id: ownerId, stage: metadata.stage,
            foreground_model: foreground, preferred_model: preferred, model, fallback: model !== preferred };
          console.log(JSON.stringify({ event: "memory_model_route", ...lastRoute }));
          return result;
        } catch (error) {
          if (error?.status !== 429 && !/quota|usage_limit|rate_limit|limit reached/i.test(`${error?.code} ${error?.message}`)) throw error;
          quotaError = error;
          // A quota rejection has no generated output. Retry this same request on
          // the other lightweight model, and avoid probing it on every tool turn.
          blockedUntil.set(model, Date.now() + 60_000);
          console.warn(JSON.stringify({ event: "memory_model_quota", model, owner_thread_id: ownerId }));
        }
      }
      throw new AgyError(`兩方記憶模型暫時沒有可用額度；既有記憶保留，交由 Codex 的記憶工作排程重試。${quotaError ? ` ${quotaError.message}` : ""}`, "MEMORY_QUOTA");
    },

    snapshot() {
      return { enabled: Boolean(settings?.enabled), gemini_model: settings?.geminiModel || "antigravity/gemini-3.8-flash",
        gpt_model: settings?.gptModel || "gpt-6-luna", last_route: lastRoute };
    },
  };
}
