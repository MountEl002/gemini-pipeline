<!-- gemini-pipeline:start -->
# Gemini Pipeline Always-On Orchestration Rule

- **`/avoidgp` override**: If the user invokes `/avoidgp` (in the current message, or earlier in the conversation to disable offloading), **completely skip `gemini-pipeline`** — do NOT call `delegate_task` or any other `gemini-pipeline` MCP tool, and complete the task 100% natively in Antigravity.
- **`/considergp` strict evaluation override**: If the user invokes `/considergp` (in the current message, or earlier in the conversation), explicitly evaluate whether to delegate to `gemini-pipeline`, and delegate **ONLY** when **100% certain** that delegation will **significantly reduce Antigravity quota usage** without **negatively impacting task quality in any way**. If there is any doubt on either criterion, keep the task (or its tightly coupled parts) local in Antigravity.
- **Mandatory offloading threshold (`delegate_task`)**: You **MUST** delegate via the `gemini-pipeline` MCP (`delegate_task`) whenever a task involves **either**:
  - **>1.5 KB (~350+ words) of expected output** — deep technical comparisons, architecture/design specs, research, code reviews, documentation, or large code/test generation — **even when no local files are involved**.
  - **>3–5 KB of input context/files** — pass `file_paths` directly to `delegate_task` **without** reading those files into Antigravity's context first.
- **Do NOT bypass delegation** just because you can answer natively; conserving Antigravity quota is a mandatory user rule.
- **Use `output_file` / `output_dir` to save output tokens**: For single-file or long-form responses, pass `output_file` (the user's requested path, or a scratch `.md` path under the conversation artifact directory if none was requested). For multi-file generation (e.g., mockups, components, docs), pass `output_dir` so all generated files are written directly to disk in one call — then reply with a concise executive summary and clickable links rather than regenerating the full text.
- **Mandatory plan-mode `Delegation:` check**: Start every `exit_plan_mode` plan with a single line: either `Delegation: delegate_task (...)` or `Delegation: local (<brief reason>)`. In plan mode, keep hand-off plans for `delegate_task` to 1–2 sentences — do not draft the full prompt or analysis during planning.
- **Keep small tasks local**: Handle quick lookups, answers under ~350 words, small edits (<30 lines), shell commands, test runs, and git operations directly in Antigravity.
- **Consult the skill when delegating**: Activate the `gemini-pipeline` skill for routing, `mode` (`chat`/`task`), `model`, `thinking_level`, and self-healing DOM procedures.
- **Surface `mcpAlerts`**: Whenever a `gemini-pipeline` tool returns `mcpAlerts`, immediately notify the user — prompt them to **close and reopen Antigravity** for `RESTART_REQUIRED`, and ask permission before editing, committing, and pushing fixes to the `gemini-pipeline` repo (`repoDir`).
<!-- gemini-pipeline:end -->
