---
name: avoidgp
description: Explicitly exclude the gemini-pipeline MCP server for the current request (or conversation) and handle the task 100% natively in Antigravity.
---

# Avoid Gemini Pipeline (`/avoidgp`)

The user has explicitly requested to **exclude the `gemini-pipeline` MCP server** from this workflow.

## Mandatory Behavior
1. **Override the always-on `gemini-pipeline` orchestration rule** for this request (or for the rest of the conversation if the user sent `/avoidgp` alone).
2. **Do NOT call any `gemini-pipeline` MCP tool** (`delegate_task`, `list_sessions`, `close_session`, `get_status`, `list_profiles`, `inspect_dom`, `update_selectors`).
3. **Do NOT offload** to Gemini Web (`gemini.google.com`) or Google AI Studio (`aistudio.google.com`).
4. **Complete the task 100% natively in Antigravity** (read files directly, reason locally, and write full responses directly in chat or to the requested file).

## Handling Both Forms
- **With a task** (e.g., `/avoidgp review src/auth.ts`): Execute the task immediately and completely inside Antigravity without touching `gemini-pipeline`.
- **Standalone** (`/avoidgp` alone): Reply briefly confirming that `gemini-pipeline` is excluded for the rest of this conversation unless the user asks to re-enable it.
