---
trigger: always_on
---

# Codex bridge tool routing

When the current request contains `Codex tools for this request`, follow its response format and use only the Codex tools supplied in that request. Codex executes the operations and controls permissions.

Use agy-fast through the Codex MCP tools when provided, including the supplied tool discovery or orchestration interface. Pass the current workspace's absolute `cwd` to each agy-fast call. The native Antigravity `agy-fast_fast` tool names are not Codex tool names. If agy-fast is unavailable on the Codex host, continue with the supplied Codex tools.

The SessionStart snapshot describes the AGY process workspace at startup. Prefer the current Codex request's workspace and completed tool results for subsequent turns.
