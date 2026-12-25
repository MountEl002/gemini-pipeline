---
name: considergp
description: Force Antigravity to explicitly evaluate whether to delegate the task to gemini-pipeline (Gemini Web / Google AI Studio), delegating ONLY when 100% certain it will significantly reduce Antigravity quota usage without negatively impacting task quality in any way.
---

# Consider Gemini Pipeline (`/considergp`)

The user has explicitly asked you to **evaluate** whether this task (or parts of it) should be delegated to the `gemini-pipeline` MCP server (`delegate_task` on Gemini Web / Google AI Studio).

## Strict Two-Part Delegation Gate (100% Certainty Required)

Delegate a task (or a bounded subtask) **ONLY** if **both** conditions are met with **100% certainty**:

1. **Significant Antigravity quota reduction**:
   - Large input context (**>3–5 KB**) that can be passed via `file_paths` **without** reading those files into Antigravity's context first, **OR**
   - Large expected output (**>1.5 KB / ~350+ words**) that can be written directly to disk via `output_file` (single file) or `output_dir` (multi-file `<!-- file: relative/path -->` extraction), clearly outweighing MCP overhead.
2. **Zero negative impact on task quality**:
   - The work is self-contained and well-bounded (e.g., standalone mockups, deep audits/reviews, research comparisons, architecture/design specs, documentation, isolated components or test suites).
   - Remote generation will not lose critical repo context, break tight cross-file invariants/imports, or bypass required local linters, typecheckers, or compilers.
   - Any generated code or docs that touch the repository are verified locally in Antigravity afterwards.

## Decision Rule
- **Any doubt on either criterion → keep it local in Antigravity.**
- **Hybrid splitting allowed**: If only part of a task clearly passes both gates (e.g., a heavy standalone doc, mockup, or audit alongside tightly coupled local edits), delegate **only** the qualifying part and complete the rest natively in Antigravity.
- In plan mode, state your decision on the first line: `Delegation: delegate_task (...)` or `Delegation: local (<brief reason>)`.
- When delegating, also read and follow the `gemini-pipeline` skill for routing (`provider`, `mode`, `model`, `thinking_level`), self-healing DOM recovery, and `mcpAlerts` handling.

## Handling Both Forms
- **With a task** (e.g., `/considergp review src/auth.ts`): Explicitly evaluate both gates, briefly state your decision (delegate vs. keep local vs. hybrid), and execute immediately.
- **Standalone** (`/considergp` alone): Reply briefly confirming that strict `/considergp` evaluation is active for this conversation (re-enabling delegation evaluation if `/avoidgp` was used earlier) — delegate only when 100% certain of both significant quota savings and zero quality impact.
