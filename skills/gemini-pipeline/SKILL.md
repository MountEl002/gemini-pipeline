---
name: gemini-pipeline
description: Offload heavy reasoning, research, code analysis, refactoring, documentation, and bulk generation tasks to Gemini Web (gemini.google.com) and Google AI Studio (aistudio.google.com) via the gemini-pipeline MCP server to conserve Antigravity quotas.
---

# Gemini Pipeline Orchestration Skill

You have access to the `gemini-pipeline` MCP server, which controls your authenticated **Gemini Web** (`gemini.google.com`) and **Google AI Studio** (`aistudio.google.com`) tabs over Chrome DevTools Protocol (CDP).

## Core Objective: Maximize Antigravity Quota Savings

Every token you read into your own context or generate yourself consumes Antigravity quota. Use `gemini-pipeline` to offload heavy cognitive and token-intensive work while keeping Antigravity focused on orchestration, file edits, command execution, and verification.

### When to Offload via `delegate_task`
- **Threshold (>3–5 KB input or >1.5 KB output)**: Offload medium/large tasks where cumulative multi-turn context savings exceed the MCP schema overhead (~1.3k tokens).
- **Large codebase / document analysis**: Pass file paths directly via `file_paths` so the MCP server attaches them natively via `input[type="file"]` (bundling >10 files on Gemini Web automatically and falling back to inlining / AI Studio failover if needed) — **do NOT read those files into Antigravity's context first**.
- **Long-form generation**: Architecture specs, test suites, documentation, migrations, boilerplate, or deep reviews — pass `output_file` (single file) or `output_dir` (multi-file `<!-- file: relative/path -->` extraction) so the full output is written directly to disk and only a short summary enters Antigravity's context.
- **Deep research, brainstorming, and multi-pass reasoning**: Offload to Gemini / AI Studio and iterate in a dedicated chat thread.
- **AI Studio Thinking Level (`thinking_level`)**: Optionally pass `"low"`, `"medium"`, or `"high"` to control AI Studio latency vs. reasoning depth (leave omitted for AI Studio's default).

### When to Keep in Antigravity
- Quick local edits (< 30 lines), running shell commands/tests, git operations, and small targeted file lookups.

## Routing, Model Selection, and Session Strategy

1. **Provider & Profile Routing (`provider`, `profile`)**:
   - Default to `provider: "auto"` and omit `profile`. The pipeline tries **`default/gemini` -> `default/aistudio` -> `<profile2>/gemini` -> `<profile2>/aistudio` ...** and automatically fails over across both providers **and** configured Chrome profiles when quota is exhausted or in cooldown.
   - Use `list_profiles` to inspect all configured profiles and their per-provider quota/cooldown status.
   - Only pin `provider` or `profile` if you specifically need that exact environment.

2. **Gemini Mode (`mode`)**:
   - On `gemini.google.com`, you can explicitly choose the **Chat** or **Task** tab via `mode: "chat"` or `mode: "task"`.
   - Use `mode: "task"` for structured, multi-step, or autonomous task-style prompts when Gemini Web displays the Task tab. Ignored when routed to AI Studio.

3. **Model Selection (`model`)**:
   - Choose the best model for the task:
     - Complex engineering, deep analysis, reasoning -> `"Neon"` (for heavy `Neon` tasks, prefer `provider: "aistudio"` + `thinking_level: "low"` since `gemini.google.com` `Neon` can stall; `provider: "auto"` also auto-fails over after 75s)
     - Fast everyday help, summarization, high-volume workloads -> `"Helium"` (most reliable on `gemini.google.com`), or `"Hydrogen"` / `"3.8 Flash"` / `"2.5 Flash"`
   - Locked/upgrade-gated model options (e.g., padlock icon on `Carbon`) are skipped automatically. On AI Studio, the pipeline uses the right-side model selection drawer search input when available.

4. **Session Management (`session_id`)**:
   - **Continue a thread** (`session_id: "<id>"`): When doing multi-turn refinement on the same topic, feature, or set of files so the model retains prior context. Use `list_sessions` to discover active threads.
   - **Start a new chat** (omit `session_id`): When switching to an unrelated task or when context pollution from an earlier task would degrade quality. Provide `session_label` to keep threads organized.
   - **Clean up**: Call `close_session` when a task thread is finished.
   - **Auto tab opening**: If `gemini.google.com` or `aistudio.google.com` tabs are not open in Chrome, the MCP server opens them automatically.

## Two-Tier Self-Healing for DOM Changes

Google periodically updates the DOM of `gemini.google.com` and `aistudio.google.com`.

- **Tier 1 (Automatic)**: `delegate_task` uses ranked fallback selector chains and heuristic self-healing, automatically persisting recovered selectors to `~/.gemini-pipeline/selectors.json`.
- **Tier 2 (On-Demand Orchestrator Adaptation)**: If `delegate_task` fails with `SelectorNotFoundError`:
  1. Call `inspect_dom` for the failing provider (`gemini` or `aistudio`).
  2. Review `selectorHealth` (broken roles) and `candidates` / `suggestedUpdates`.
  3. Call `update_selectors` with the corrected CSS/ARIA selector chains.
  4. Retry `delegate_task`.

## Preflight & Troubleshooting

- Call `get_status` to check Chrome CDP connectivity, active tabs, and quota/cooldown status.
- If `cdpConnected` is `false`, `delegate_task` and `inspect_dom` automatically launch `gemini-pipeline`'s dedicated Chrome window on port `9333` (disable with `GEMINI_PIPELINE_AUTO_LAUNCH=false`). Users only need to run `gemini-pipeline launch-chrome` once per device to sign in.
- If `delegate_task` fails with `AuthRequiredError` or `CaptchaRequiredError`, do **not** treat it as quota exhaustion or DOM breakage — ask the user to sign in or complete the verification manually in the Chrome window, then retry.

## Real-Time Diagnostics Alerts & Cross-Device Auto-Update Protocol

Tool responses (`delegate_task`, `get_status`) may include a low-noise `mcpAlerts` array:

- **`RESTART_REQUIRED` (`severity: "update"`)**: This device automatically pulled a newer version of `gemini-pipeline` from GitHub (`git pull --ff-only`), installed changed dependencies if needed, and rebuilt `dist/`. Immediately tell the user and prompt them to **close and reopen Antigravity** (or reload MCP servers) to load the update.
- **`UPDATE_DIRTY_TREE` (`severity: "update"`)**: A newer version is on GitHub, but local uncommitted changes prevented auto-pull. Notify the user and share `repoDir`.
- **Critical issues / actionable improvements (`severity: "critical" | "suggestion"`)**: If `mcpAlerts` surfaces a critical bug or actionable improvement (or you observe a real bug/regression in `gemini-pipeline` during real-time use), **proactively alert the user** with a concise summary and **ask for permission** before editing the MCP repo.
  - **Only after the user approves**: make the fix in `repoDir`, run `npm run typecheck && npm run build && npm test`, commit with a clear message, and push to GitHub so other devices automatically pull it on their next background check.
