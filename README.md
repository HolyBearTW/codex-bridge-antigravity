# codex-bridge-antigravity

[English](README.md) | [繁體中文](README.zh-TW.md) | [简体中文](README.zh-CN.md) | [日本語](README.ja.md)

**HolyBear Windows x64 template v0.1.1-holybear** — [Download the installation bundle](https://github.com/HolyBearTW/codex-bridge-antigravity/releases/tag/v0.1.1-holybear). Includes Powertools/agy-fast installation and lightweight memory routing that follows the source chat's provider.

A lightweight local OpenAI Responses API bridge that seamlessly integrates the official Google Antigravity CLI (`agy`) into OpenAI Codex (Desktop & CLI), while preserving native GPT model routing and authentication.

![Codex model picker showing native GPT and Antigravity models](assets/model-selector.png)

---

## Overview

OpenAI Codex configures WebSocket and HTTP endpoints at the provider level rather than per model. `codex-bridge-antigravity` installs a smart local reverse proxy/router on your machine:

- **Native GPT/Codex Models**: Forwarded untouched to the official OpenAI/ChatGPT backend, preserving your existing Codex Bearer login and session.
- **Antigravity Models (`antigravity/*`)**: Intercepted locally, transformed into official `agy` CLI executions using `stream-json` event streaming, and returned as standard OpenAI Responses SSE/WebSocket streams.

This allows you to seamlessly switch between GPT and Gemini models directly from the Codex model picker dropdown within the exact same workspace.

```
┌─────────────────────────────────────────────────────────────┐
│                        Codex Client                         │
└──────────────────────────────┬──────────────────────────────┘
                               │
                               ▼ (Provider Route: 127.0.0.1:17842)
┌─────────────────────────────────────────────────────────────┐
│                  codex-bridge-antigravity                   │
│                                                             │
│   ┌───────────────────────────┐   ┌─────────────────────┐   │
│   │   Native GPT / Codex      │   │   antigravity/*     │   │
│   └─────────────┬─────────────┘   └──────────┬──────────┘   │
└─────────────────┼────────────────────────────┼──────────────┘
                  │                            │
                  ▼                            ▼
┌──────────────────────────────────┐   ┌──────────────────────┐
│  Official OpenAI/ChatGPT Backend │   │ Google Antigravity   │
│  (Bearer Token Passthrough)      │   │ CLI (`agy`)          │
└──────────────────────────────────┘   └──────────────────────┘
```

---

## Key Features

- **Zero-Disruption Coexistence**: GPT models continue working via official OpenAI endpoints without going through Antigravity.
- **Dynamic Model Catalog**: Automatically synchronizes models from `agy models` (e.g. Gemini 3.8 Flash, Gemini 3.8 Pro).
- **Codex Switcher Compatibility**: Configured with `use_responses_lite = false` to eliminate upstream account validation failures when switching models in Codex.
- **Compaction & History Support**: Full `/v1/responses/compact` handler adhering to OpenAI Compact specifications, enabling seamless automatic conversation compaction.
- **Single-Command Setup & Rollback**: Safely patches `~/.codex/config.toml` with backup, and provides one-command rollback via `disconnect`.

### Image Input

Antigravity model routes advertise `input_modalities: ["text", "image"]`. Local images are stored as private copies under `~/.codex-bridge-antigravity/cache/images`, made readable by `agy`, and inspected in a required image preflight before the main turn. The bridge recognizes `data:image/...;base64,...`, `file://...`, local file paths, and HTTPS image URLs; native GPT routes remain unchanged.

---

## Prerequisites

- **Node.js**: `>= 22.15`
- **Google Antigravity CLI (`agy`)**: Installed and authenticated (`agy models` must list available models).
- **OpenAI Codex**: Desktop app or CLI installed.

---

## Quick Start

### Windows x64 Installation

Download and extract `codex-bridge-antigravity-v0.1.1-holybear-windows-x64.zip` from the release above. In the extracted directory, run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install-windows.ps1 -Workspace 'C:\path\to\your-project' -EnableMemoryRouting
npm run plugins:install
```

Sign in to Codex and the official `agy` CLI with your own ChatGPT and Google accounts first. The installer verifies the x64 launcher's SHA-256 and registers a current-user background service. `-EnableMemoryRouting` enables memories and prefers Flash for Gemini chats or GPT-6-Luna for GPT chats. A quota rejection switches to the other provider and consumes that provider's allowance. Omit this flag to keep your existing memory settings.

If another checkout already owns the bridge service, run `node src/cli.mjs disconnect` from that checkout before installing this version. Reopen Codex after installation, and reopen Antigravity to load Powertools. The Antigravity quota dashboard is available at `http://127.0.0.1:17842/usage`.

### 1. Verification & Diagnostics

Clone this repository and verify your local environment:

```bash
git clone --branch v0.1.1-holybear https://github.com/HolyBearTW/codex-bridge-antigravity.git
cd codex-bridge-antigravity

# Run automated test suite
npm test

# Run diagnostic check for agy and Codex paths
node src/cli.mjs doctor
```

### 2. Start Local Daemon

Start the local bridge server (defaults to port `17842`):

```bash
node src/cli.mjs serve --cwd "$PWD"
```

In another terminal, test the endpoints directly:

```bash
# Health check
curl http://127.0.0.1:17842/healthz

# List catalog models
curl http://127.0.0.1:17842/v1/models

# Direct response test
curl http://127.0.0.1:17842/v1/responses \
  -H 'content-type: application/json' \
  -d '{"model":"antigravity/gemini-3.8-flash-low","input":"Reply with exactly AGY_OK"}'
```

### 3. Integrate with Codex

Install the bridge into your local Codex configuration:

```bash
node src/cli.mjs setup --cwd "$PWD" --replace-codex-route
```

Restart your Codex Desktop application or restart the Codex CLI. You will now see `Gemini 3.8 Flash ...` models alongside native GPT models in the model dropdown.

### 4. Install Antigravity Plugins (Windows, Optional)

Install [Agy Powertools](https://github.com/WhiteBr1ck/agy-powertools) and [agy-fast](https://github.com/INK-Q/agy-fast):

```powershell
npm run plugins:install
# If the bridge uses a specific agy executable:
npm run plugins:install -- -AgyPath 'C:\path\to\agy.exe'
```

The script downloads both projects, runs their official installers, backs up Codex and Antigravity configuration to `backups/agy-plugins-*`, then validates and enables the plugins. To use existing local checkouts, pass `-PowertoolsSource` and `-FastSource`.

- **Powertools** adds context telemetry, usage statistics and conversation features to Antigravity, including desktop and CLI usage records. Reopen Antigravity to load its interface.
- **agy-fast** installs the native plugin and registers its five batching tools with Codex using `codex mcp add agy-fast`. If the MCP tools have not appeared in Codex, start a new session. Pass the current workspace's absolute `cwd` on each call.

Codex executes tools for bridge conversations. The bundled `codex-bridge.local.md` rule routes agy-fast through the tools supplied by Codex for the current turn. The bridge service can keep running; new AGY sessions discover the plugins. Installation does not force either client to close.

### Background Memory Routing

Enable source-chat routing for memory extraction and consolidation in the bridge's `config.json`:

```json
"memoryRouting": {
  "enabled": true,
  "geminiModel": "antigravity/gemini-3.8-flash",
  "gptModel": "gpt-6-luna"
}
```

Gemini chats prefer Flash; GPT chats prefer GPT-6-Luna. Memory requests use low reasoning effort and Standard service, independently of the foreground model. A quota rejection retries the same request on the other lightweight model, consuming that provider's allowance. If both are exhausted, the bridge returns a retryable error; Codex retains the job for its normal memory retry schedule.

The router uses Codex memory metadata and the local jobs database, reading the source chat's current model for every request. Switching back to GPT restores GPT preference. Inspect `memory_routing` in `/healthz` and `memory_model_route` logs for the selected model.

Also set `extract_model = "gpt-6-luna"` and `consolidation_model = "gpt-6-luna"` under Codex's `[memories]` so the client prepares context using the lightweight model's limits. Codex's own account quota guard may still defer starting a background job; bridge failover applies after a memory request reaches it.

### 5. Disconnect & Restore

To restore your pre-setup Codex configuration at any time:

```bash
node src/cli.mjs disconnect
```

---

## Execution Modes

When running `serve`, you can specify the tool execution mode:

- **`accept-edits` (Default)**: AGY executes coding tools directly inside your specified working directory.
- **`plan`**: Read-only planning mode for inspection and analysis without writing file changes:
  ```bash
  node src/cli.mjs serve --cwd "$PWD" --mode plan
  ```

---

## Configuration & Environment Variables

The default configuration file is saved in `~/.codex-bridge-antigravity/`.

You can override paths and ports using environment variables:

| Variable | Description | Default |
|---|---|---|
| `PORT` | Bridge HTTP/WebSocket listening port | `17842` |
| `AGY_PATH` | Path to the official `agy` executable | Discovered from `$PATH` |
| `CODEX_HOME` | Codex configuration directory | `~/.codex` |
| `CODEX_ANTIGRAVITY_HOME` | Bridge runtime state directory | `~/.codex-bridge-antigravity` |

---

## Troubleshooting

- **Model Switcher Error (`use_responses_lite`)**: If you experience an error when selecting an Antigravity model in Codex, ensure you are running this bridge where `use_responses_lite` is set to `false`.
- **Port Conflicts**: If port `17842` is occupied by another process, specify `PORT=17845 node src/cli.mjs serve` and update setup accordingly.
- **Authentication Expired**: If AGY returns an authentication error, re-run `agy auth` in your browser to refresh your Google session.

---

## Compliance & Disclaimer

`codex-bridge-antigravity` is an independent, non-commercial personal productivity tool designed for individual developers to connect their own locally authenticated tools on `localhost`.

- This project is not affiliated with, endorsed by, or sponsored by OpenAI or Google.
- Requests sent through this bridge use your own local authentication and existing account quotas.
- Not intended for multi-tenant hosting, public proxying, commercial resale, or unauthorized model distillation.

---

## License

[MIT](LICENSE) © 2026 Jakevin
