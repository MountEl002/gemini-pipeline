import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CdpClient } from '../src/browser/cdp-client.js';
import { createPipelineMcpServer } from '../src/mcp/server.js';
import { PipelineOrchestrator } from '../src/orchestrator/orchestrator.js';
import type { ProviderDriver } from '../src/providers/base-provider.js';

describe('MCP Server integration', () => {
  let tmpDir: string;
  let client: Client;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gemini-pipeline-mcp-'));

    const mockCdp = {
      endpoint: 'http://127.0.0.1:9222',
      checkConnection: vi.fn(async () => ({
        connected: true,
        tabs: [{ url: 'https://gemini.google.com/app', title: 'Gemini', provider: 'gemini' }],
      })),
      closeTabByUrl: vi.fn(async () => false),
      disconnect: vi.fn(async () => {}),
    } as unknown as CdpClient;

    const orchestrator = new PipelineOrchestrator({
      homeDir: tmpDir,
      cdpClient: mockCdp,
      providers: {
        gemini: {
          name: 'gemini',
          execute: vi.fn(async () => ({
            response: 'MCP delegated answer',
            url: 'https://gemini.google.com/app/mcp-1',
            modeSelected: 'task',
            modelSelected: 'Neon',
            healedSelectors: [],
          })),
        } as ProviderDriver,
        aistudio: {
          name: 'aistudio',
          execute: vi.fn(async () => ({
            response: 'AI Studio answer',
            url: 'https://aistudio.google.com/prompts/mcp-2',
            healedSelectors: [],
          })),
        } as ProviderDriver,
      },
    });

    const server = createPipelineMcpServer(orchestrator);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    client = new Client({ name: 'test-client', version: '0.1.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  });

  afterEach(async () => {
    await client.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('registers all 7 expected MCP tools', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'close_session',
      'delegate_task',
      'get_status',
      'inspect_dom',
      'list_profiles',
      'list_sessions',
      'update_selectors',
    ]);
  });

  it('executes delegate_task, list_sessions, get_status, update_selectors, and close_session', async () => {
    const delegateRes = await client.callTool({
      name: 'delegate_task',
      arguments: { prompt: 'Summarize MCP', mode: 'task', model: 'Neon' },
    });
    expect(delegateRes.isError).toBeFalsy();
    const delegated = JSON.parse(
      (delegateRes.content as Array<{ type: string; text: string }>)[0]!.text,
    );
    expect(delegated.provider).toBe('gemini');
    expect(delegated.modeRequested).toBe('task');
    expect(delegated.modeSelected).toBe('task');
    expect(delegated.response).toBe('MCP delegated answer');

    const listRes = await client.callTool({ name: 'list_sessions', arguments: {} });
    const listed = JSON.parse((listRes.content as Array<{ type: string; text: string }>)[0]!.text);
    expect(listed.count).toBe(1);

    const statusRes = await client.callTool({ name: 'get_status', arguments: {} });
    const status = JSON.parse(
      (statusRes.content as Array<{ type: string; text: string }>)[0]!.text,
    );
    expect(status.cdpConnected).toBe(true);
    expect(status.sessions.active).toBe(1);

    const profilesRes = await client.callTool({ name: 'list_profiles', arguments: {} });
    const profiles = JSON.parse(
      (profilesRes.content as Array<{ type: string; text: string }>)[0]!.text,
    );
    expect(profiles.count).toBe(1);
    expect(profiles.profiles[0].name).toBe('default');

    const updateRes = await client.callTool({
      name: 'update_selectors',
      arguments: {
        provider: 'gemini',
        selectors: { sendButton: ['button[aria-label="Send now"]'] },
      },
    });
    const updated = JSON.parse(
      (updateRes.content as Array<{ type: string; text: string }>)[0]!.text,
    );
    expect(updated.selectors.sendButton[0]).toBe('button[aria-label="Send now"]');

    const closeRes = await client.callTool({
      name: 'close_session',
      arguments: { session_id: delegated.sessionId },
    });
    expect(closeRes.isError).toBeFalsy();

    // Closing an unknown session returns structured isError
    const errRes = await client.callTool({
      name: 'close_session',
      arguments: { session_id: 'unknown-id' },
    });
    expect(errRes.isError).toBe(true);

    // Updating selectors with an unknown role key returns structured isError
    const badSelectorRes = await client.callTool({
      name: 'update_selectors',
      arguments: {
        provider: 'gemini',
        selectors: { prompt_input: ['textarea'] },
      },
    });
    expect(badSelectorRes.isError).toBe(true);
    const badText = (badSelectorRes.content as Array<{ type: string; text: string }>)[0]!.text;
    expect(badText).toContain('Unknown selector role');
  });
});
