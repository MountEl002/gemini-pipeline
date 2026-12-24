#!/usr/bin/env node
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { PipelineOrchestrator } from '../orchestrator/orchestrator.js';
import { createPipelineMcpServer } from './server.js';

export async function startMcpServer(options?: {
  homeDir?: string;
  cdpEndpoint?: string;
}): Promise<void> {
  const orchestrator = new PipelineOrchestrator({
    homeDir: options?.homeDir,
    cdpEndpoint: options?.cdpEndpoint,
  });
  const server = createPipelineMcpServer(orchestrator);
  const transport = new StdioServerTransport();

  const cleanup = async () => {
    orchestrator.autoUpdater.stop();
    await orchestrator.cdp.disconnect().catch(() => {});
    process.exit(0);
  };

  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  await server.connect(transport);
  orchestrator.autoUpdater.startBackgroundCheck();
  console.error(
    `[gemini-pipeline] MCP server running on stdio (CDP: ${orchestrator.cdp.endpoint}, state: ${orchestrator.stateDir})`,
  );
}

function isDirectExecution(): boolean {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  startMcpServer().catch((err) => {
    console.error('[gemini-pipeline] Fatal MCP server error:', err);
    process.exit(1);
  });
}
