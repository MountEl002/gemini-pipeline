# gemini-pipeline

An MCP server and CLI that lets **Antigravity** (and any MCP-compatible IDE/agent) orchestrate and offload tasks to your authenticated **Gemini Web** (`gemini.google.com`) and **Google AI Studio** (`aistudio.google.com`) accounts via Chrome DevTools Protocol (CDP).

## Why `gemini-pipeline`?

- **Conserve Antigravity Quotas**: Offload heavy analysis, research, code review, documentation, and bulk generation to your separate Gemini Web and AI Studio quotas.
- **Zero-Token Disk Pass-Through**: Pass `file_paths` and `output_file` to `delegate_task`. The MCP server reads input files directly from disk and writes long outputs directly to disk—returning only a compact summary to Antigravity so your Antigravity context window stays lean.
- **Automatic Quota Failover (`gemini.google.com` -> `aistudio.google.com`)**: In `auto` mode, tasks route to Gemini Web first. If Gemini Web hits a rate/quota limit, `gemini-pipeline` records the cooldown in `~/.gemini-pipeline/quota-state.json` and automatically fails over to Google AI Studio.
- **Full Orchestrator Freedom**: Antigravity decides whether to continue an existing chat thread (`session_id`) or start a fresh thread, and selects the best model (`model`) for each task.
- **Two-Tier Self-Healing DOM Adaptation**:
  - **Tier 1 (Automatic)**: Ranked fallback selector chains + live DOM heuristic recovery persisted to `~/.gemini-pipeline/selectors.json`.
  - **Tier 2 (On-Demand)**: When Google ships breaking UI changes, Antigravity can call `inspect_dom` and `update_selectors` to adapt without waiting for a package update.
- **Portable Across Projects & Devices**: One global MCP server, shared state in `~/.gemini-pipeline/`, and a companion Antigravity Skill (`SKILL.md`).

---

## Architecture

```
Antigravity / Antigravity IDE (Orchestrator + SKILL.md)
        │  MCP over stdio
        ▼
gemini-pipeline MCP Server
  ├── Disk Pass-Through (file_paths / output_file)
  ├── Quota & Failover Router (gemini.google.com -> aistudio.google.com)
  ├── Two-Tier Self-Healing Selector Resolver
  └── Shared State (~/.gemini-pipeline/*.json)
        │  Playwright Core over Chrome DevTools Protocol (CDP :9333)
        ▼
Google Chrome (Dedicated Persistent Profile)
  ├── Tab: https://gemini.google.com/app
  └── Tab: https://aistudio.google.com/prompts/new_chat
```

---

## Prerequisites

- **Node.js** `>= 20.0.0`
- **Google Chrome** (or Chromium / Edge)
- Active Google account signed into [Gemini](https://gemini.google.com/app) and [Google AI Studio](https://aistudio.google.com/prompts/new_chat)

---

## Quick Start

### 1. Install & Build

```bash
git clone https://github.com/MountEl002/gemini-pipeline.git
cd gemini-pipeline
npm install
npm run build
npm link   # makes `gemini-pipeline` and `gemini-pipeline-mcp` available globally
```

### 2. Initialize State & Install the Antigravity Skill

```bash
gemini-pipeline init
```

This initializes `~/.gemini-pipeline/`, installs `skills/gemini-pipeline/SKILL.md`, `skills/avoidgp/SKILL.md`, and `skills/considergp/SKILL.md` into `~/.gemini/config/skills/`, idempotently adds the always-on orchestration rule block to `~/.gemini/config/GEMINI.md` (pass `--no-rule` to skip), and prints the MCP configuration snippet for Antigravity.

> **Controlling delegation on demand (`/avoidgp` & `/considergp`):**
> - `/avoidgp <your task>` forces a single task to run 100% natively in Antigravity (or send `/avoidgp` alone to exclude `gemini-pipeline` for the rest of that conversation).
> - `/considergp <your task>` forces Antigravity to explicitly evaluate delegation and delegate **only** when 100% certain of both significant quota savings and zero negative quality impact (or send `/considergp` alone to apply this strict gate for the rest of the conversation).

Add the printed MCP server configuration to your Antigravity / MCP client config:

```json
{
  "mcpServers": {
    "gemini-pipeline": {
      "command": "gemini-pipeline",
      "args": ["serve"],
      "env": {
        "GEMINI_PIPELINE_CDP_PORT": "9333"
      }
    }
  }
}
```

### 3. One-Time Chrome Sign-In

```bash
gemini-pipeline launch-chrome
```

This starts a dedicated Chrome window on port `9333` (avoiding collisions with regular Chrome's `9222`) using a persistent profile at `~/.gemini-pipeline/chrome-profile`, opening Gemini and AI Studio tabs. Sign in **once per device**—your session persists across restarts.

After that one-time setup, **`gemini-pipeline` automatically launches its own signed-in Chrome window on demand** whenever `delegate_task` or `inspect_dom` runs and Chrome isn't already open (no user intervention or "Allow remote debugging" prompt). Set `GEMINI_PIPELINE_AUTO_LAUNCH=false` to disable auto-launch.

> **Using your existing Chrome with `chrome://inspect/#remote-debugging`?**  
> Modern Chrome exposes a WebSocket URL via its `DevToolsActivePort` file instead of `http://127.0.0.1:9222/json/version`. `gemini-pipeline` automatically detects and falls back to `DevToolsActivePort` across Windows, macOS, and Linux, and automatically opens Gemini/AI Studio tabs if they are not already open.

### 4. (Optional) Add Multiple Chrome Profiles for Extra Quota

You can sign into more than one Google account in separate persistent Chrome profiles. When the quota on one profile is exhausted, `gemini-pipeline` automatically launches and fails over to the next profile:

```bash
gemini-pipeline profile add work --label "Work Google account"
gemini-pipeline launch-chrome --profile work   # sign in once
gemini-pipeline profile list
```

In `auto` mode without a pinned `profile`, the failover order is:
`default/gemini` -> `default/aistudio` -> `work/gemini` -> `work/aistudio` -> ...

### 5. Verify Setup

```bash
gemini-pipeline doctor
```

---

## CLI Commands

| Command | Description |
| --- | --- |
| `gemini-pipeline launch-chrome` | Launch Chrome with CDP (`--remote-debugging-port=9333`) and a dedicated profile for one-time sign-in. Options: `--profile`, `--port`, `--profile-dir`, `--chrome-path`, `--no-open-tabs`. |
| `gemini-pipeline ui` | Open a local web dashboard (`http://127.0.0.1:3847`) to view, add, rename, delete, toggle, and launch Chrome profiles. Options: `--port`, `--no-open`. |
| `gemini-pipeline update` | Check GitHub for updates, run `git pull --ff-only`, run `npm install` only if `package.json`/`package-lock.json` changed, and rebuild `dist/`. (Runs automatically in the background; set `GEMINI_PIPELINE_AUTO_UPDATE=false` to disable.) |
| `gemini-pipeline profile add <name>` | Register a new Chrome profile in `profiles.json` (auto-assigns a free CDP port). Options: `--port`, `--label`. |
| `gemini-pipeline profile rename <old> <new>` | Rename a non-default profile (preserves Chrome directory, quotas, and sessions). |
| `gemini-pipeline profile list` | List all configured Chrome profiles and their per-provider quota/cooldown status. Options: `--json`. |
| `gemini-pipeline profile remove <name>` | Remove a non-default profile from `profiles.json`. |
| `gemini-pipeline doctor` | Check Node version, CDP connection, open tabs, quota/cooldown states, sessions, and selector metadata. Options: `--cdp-url`, `--json`. |
| `gemini-pipeline inspect [provider]` | Inspect live DOM of `gemini`, `aistudio`, or `all`, verify configured selectors, and print suggested updates. Options: `--auto-apply`, `--cdp-url`, `--json`. |
| `gemini-pipeline init` | Initialize `~/.gemini-pipeline`, install companion `SKILL.md`, and print MCP config. Options: `--skill-dir`, `--cdp-port`, `--dry-run`. |
| `gemini-pipeline serve` | Run the MCP server over stdio. Options: `--cdp-url`, `--home-dir`. |

---

## MCP Tools

| Tool | Purpose |
| --- | --- |
| `delegate_task` | Send a prompt to Gemini Web or AI Studio. Supports `file_paths` (hybrid native upload + 10-file bundling + inline fallback), `output_file` (single file), `output_dir` (multi-file extraction with path-traversal protection), `profile`, `provider` (`auto` \| `gemini` \| `aistudio`), `mode` (`chat` \| `task` on Gemini Web), `thinking_level` (`low` \| `medium` \| `high` on AI Studio), `model` (e.g., `Neon`, `Helium`, `Hydrogen`, `Carbon`, `3.8 Flash`), `session_id`, `session_label`, and `timeout_ms`. Auto-opens/reuses warm tabs, prevents >30k-char truncation by auto-routing to AI Studio, and fails over across providers and profiles on quota exhaustion. |
| `list_sessions` | List tracked chat threads from `sessions.json` (filterable by `provider` and `include_closed`). |
| `close_session` | Mark a session closed and optionally close its Chrome tab (`close_tab: true`). |
| `get_status` | Return CDP connectivity, open tabs, provider quota/cooldown states, session counts, and selector metadata. |
| `inspect_dom` | Inspect the live DOM of `gemini` or `aistudio`, test configured selectors, and return interactive element candidates + `suggestedUpdates` (with optional `auto_apply`). |
| `list_profiles` | List all configured Chrome profiles, their CDP ports, enabled status, and per-profile quota/cooldown status. |
| `update_selectors` | Update or reset ranked selector chains in `~/.gemini-pipeline/selectors.json` for `gemini` or `aistudio`. |

---

## Shared Local State (`~/.gemini-pipeline/`)

You can override the state directory via `GEMINI_PIPELINE_HOME`.

- `sessions.json` — Active and closed chat thread metadata (ID, provider, model, URL, label, timestamps, message count).
- `selectors.json` — Ranked fallback CSS/ARIA selector chains for Gemini Web and AI Studio, updated automatically during self-healing or via `update_selectors`.
- `quota-state.json` — Provider availability, exhaustion timestamps, cooldown expiration, and failover counters.
- `chrome-profile/` — Dedicated persistent Chrome profile directory for CDP sessions.

---

## Development & Testing

```bash
npm run typecheck   # TypeScript strict type-checking
npm run build       # Compile src/ -> dist/
npm test            # Run Vitest unit & integration suite
```

## License

MIT — see [LICENSE](LICENSE).
