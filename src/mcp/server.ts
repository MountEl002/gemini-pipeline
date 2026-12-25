import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { PipelineOrchestrator } from '../orchestrator/orchestrator.js';
import {
  GeminiModeSchema,
  ProviderNameSchema,
  ProviderPreferenceSchema,
  ThinkingLevelSchema,
  type SelectorRole,
} from '../types.js';

function formatToolResult(payload: unknown) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function formatToolError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  const name = err instanceof Error ? err.name : 'Error';
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ error: name, message }, null, 2),
      },
    ],
  };
}

export function createPipelineMcpServer(
  orchestrator: PipelineOrchestrator = new PipelineOrchestrator(),
): McpServer {
  const server = new McpServer(
    {
      name: 'gemini-pipeline',
      version: '0.1.0',
    },
    {
      instructions:
        'Use delegate_task to offload medium/heavy tasks (>3-5 KB input or >1.5 KB output) to Gemini Web or Google AI Studio via file_paths and output_file/output_dir. Keep small edits (<30 lines) local, honor /avoidgp, and always surface mcpAlerts.',
    },
  );

  // 1. delegate_task
  server.tool(
    'delegate_task',
    'Offload a task to Gemini Web (gemini.google.com) or Google AI Studio (aistudio.google.com) via Chrome CDP. Supports disk pass-through (file_paths, output_file) to save Antigravity context tokens, model selection, session continuation or new threads, and automatic failover from Gemini to AI Studio on quota exhaustion.',
    {
      prompt: z.string().min(1).describe('The task or prompt to send to Gemini / AI Studio.'),
      file_paths: z
        .array(z.string().min(1))
        .optional()
        .describe(
          'Optional list of local file paths to read directly from disk and attach to the prompt (saves Antigravity context tokens).',
        ),
      output_file: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Optional local file path where the full model response will be written on disk. Only a compact summary is returned to Antigravity.',
        ),
      output_dir: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Optional local directory for multi-file generation. Instructs the model to emit <!-- file: relative/path --> fenced blocks, writes them safely under output_dir, and returns only a compact manifest.',
        ),
      profile: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Optional Chrome profile name from profiles.json (e.g. 'default', 'work'). Omit to allow automatic cross-profile failover when quota is exhausted.",
        ),
      provider: ProviderPreferenceSchema.default('auto').describe(
        "Target provider: 'auto' (default: prefers gemini, auto-fails over to aistudio on quota exhaustion), 'gemini', or 'aistudio'.",
      ),
      mode: GeminiModeSchema.optional().describe(
        "Optional Gemini Web mode: 'chat' (standard conversation) or 'task' (Gemini Task tab). Ignored on AI Studio.",
      ),
      thinking_level: ThinkingLevelSchema.optional().describe(
        "Optional AI Studio thinking level: 'low', 'medium', or 'high'. Leave omitted to use AI Studio's default.",
      ),
      model: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Preferred model to select in the provider UI (e.g. 'Neon', 'Helium', 'Hydrogen', 'Carbon', '3.8 Flash', '2.5 Pro', '2.5 Flash').",
        ),
      session_id: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Optional existing session ID from a previous delegate_task or list_sessions call to continue that chat thread. Omit to open a new chat.',
        ),
      session_label: z
        .string()
        .min(1)
        .optional()
        .describe('Optional human-readable label for a newly created session.'),
      timeout_ms: z
        .number()
        .int()
        .min(5000)
        .max(900000)
        .optional()
        .describe('Maximum time in milliseconds to wait for the response (default: 180000).'),
    },
    async (args) => {
      try {
        const result = await orchestrator.delegateTask(args);
        return formatToolResult(result);
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  // 2. list_sessions
  server.tool(
    'list_sessions',
    'List active (and optionally closed) Gemini Web and AI Studio chat sessions tracked in ~/.gemini-pipeline/sessions.json.',
    {
      profile: z.string().min(1).optional().describe('Filter by Chrome profile name.'),
      provider: ProviderNameSchema.optional().describe('Filter by provider (gemini or aistudio).'),
      include_closed: z
        .boolean()
        .default(false)
        .describe('Whether to include closed sessions in the result.'),
    },
    async (args) => {
      try {
        const sessions = await orchestrator.listSessions({
          profile: args.profile,
          provider: args.provider,
          includeClosed: args.include_closed,
        });
        return formatToolResult({ count: sessions.length, sessions });
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  // 3. close_session
  server.tool(
    'close_session',
    'Mark a tracked chat session as closed in sessions.json and optionally close its browser tab in Chrome.',
    {
      session_id: z.string().min(1).describe('The session ID to close.'),
      close_tab: z
        .boolean()
        .default(false)
        .describe('If true, also closes the corresponding Chrome tab if it is still open.'),
    },
    async (args) => {
      try {
        const result = await orchestrator.closeSession(args.session_id, {
          closeTab: args.close_tab,
        });
        return formatToolResult(result);
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  // 4. get_status
  server.tool(
    'get_status',
    'Check Chrome CDP connectivity, open provider tabs, quota/cooldown states for Gemini and AI Studio, active session counts, and selector metadata.',
    {},
    async () => {
      try {
        const status = await orchestrator.getStatus();
        return formatToolResult(status);
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  // 5. inspect_dom
  server.tool(
    'inspect_dom',
    'Inspect the live DOM of gemini.google.com or aistudio.google.com via Chrome CDP, test configured selectors, and return interactive element candidates plus suggested selector updates for self-healing.',
    {
      provider: ProviderNameSchema.describe('Which provider site to inspect (gemini or aistudio).'),
      profile: z
        .string()
        .min(1)
        .optional()
        .describe('Optional Chrome profile name to inspect (defaults to default profile).'),
      auto_apply: z
        .boolean()
        .default(false)
        .describe(
          'If true, automatically merges heuristic suggestedUpdates into ~/.gemini-pipeline/selectors.json.',
        ),
    },
    async (args) => {
      try {
        const report = await orchestrator.inspectDom(args.provider, {
          autoApply: args.auto_apply,
          profile: args.profile,
        });
        return formatToolResult(report);
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  // 6. update_selectors
  server.tool(
    'update_selectors',
    'Update or reset the CSS/ARIA selector chains stored in ~/.gemini-pipeline/selectors.json for gemini or aistudio after inspecting DOM changes.',
    {
      provider: ProviderNameSchema.describe('Target provider (gemini or aistudio).'),
      selectors: z
        .record(z.string(), z.array(z.string().min(1)))
        .optional()
        .describe(
          'Map of selector role (promptInput, sendButton, stopButton, responseContainer, modelSelector, modelOption, newChatButton, quotaBanner, fileUploadInput, chatModeButton, taskModeButton) to ranked CSS selector arrays.',
        ),
      merge: z
        .boolean()
        .default(true)
        .describe('When true (default), prepends new selectors ahead of existing fallbacks.'),
      reset: z
        .boolean()
        .default(false)
        .describe('When true, resets the provider selectors back to built-in defaults.'),
    },
    async (args) => {
      try {
        const entry = await orchestrator.updateSelectors(
          args.provider,
          args.selectors as Partial<Record<SelectorRole, string[]>> | undefined,
          { merge: args.merge, reset: args.reset },
        );
        return formatToolResult({ provider: args.provider, ...entry });
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  // 7. list_profiles
  server.tool(
    'list_profiles',
    'List all configured Chrome profiles, their CDP ports, enabled status, and per-profile quota/cooldown status for Gemini and AI Studio.',
    {
      include_disabled: z
        .boolean()
        .default(false)
        .describe('Whether to include disabled profiles in the result.'),
    },
    async (args) => {
      try {
        const profiles = await orchestrator.listProfiles({
          includeDisabled: args.include_disabled,
        });
        return formatToolResult({ count: profiles.length, profiles });
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  return server;
}
