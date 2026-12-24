<!-- gemini-pipeline:start -->
# Gemini Pipeline Always-On Orchestration Rule

- **Evaluate every medium/heavy task for offloading**: When a task involves **>3–5 KB of input context** or **>1.5 KB of expected output** (multi-file audits, architecture specs, documentation, large code/test generation, deep research), prefer delegating via the `gemini-pipeline` MCP (`delegate_task` with `file_paths` and `output_file`) so large context stays out of Antigravity's quota.
- **Keep small tasks local**: Handle quick edits (<30 lines), shell commands, test runs, and git operations directly in Antigravity.
- **Consult the skill when delegating**: Activate the `gemini-pipeline` skill for full routing, `mode` (`chat`/`task`), `model`, `thinking_level`, and self-healing DOM procedures.
- **Surface `mcpAlerts`**: Whenever a `gemini-pipeline` tool returns `mcpAlerts`, immediately notify the user — prompt them to **close and reopen Antigravity** for `RESTART_REQUIRED`, and ask permission before editing, committing, and pushing fixes to the `gemini-pipeline` repo (`repoDir`).
<!-- gemini-pipeline:end -->
