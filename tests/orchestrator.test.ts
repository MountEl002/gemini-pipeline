import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CdpClient } from '../src/browser/cdp-client.js';
import { PipelineOrchestrator } from '../src/orchestrator/orchestrator.js';
import type { AutoUpdater } from '../src/updater/auto-updater.js';
import type {
  ProviderDriver,
  ProviderExecuteOptions,
  ProviderExecuteResult,
} from '../src/providers/base-provider.js';
import {
  AuthRequiredError,
  CaptchaRequiredError,
  PromptTruncatedError,
  ProviderTransientError,
  QuotaExhaustedError,
  type ProviderName,
} from '../src/types.js';

function createMockCdp(tabs: Array<{ url: string; title: string; provider?: ProviderName }> = []) {
  return {
    endpoint: 'http://127.0.0.1:9222',
    checkConnection: vi.fn(async () => ({ connected: true, tabs })),
    closeTabByUrl: vi.fn(async () => true),
    disconnect: vi.fn(async () => {}),
  } as unknown as CdpClient;
}

describe('PipelineOrchestrator', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gemini-pipeline-orch-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('routes to gemini by default and creates a session', async () => {
    const geminiExec = vi.fn(
      async (_opts: ProviderExecuteOptions): Promise<ProviderExecuteResult> => ({
        response: 'Hello from Gemini!',
        url: 'https://gemini.google.com/app/thread-1',
        modeSelected: 'task',
        modelSelected: 'Neon',
        healedSelectors: [],
      }),
    );
    const aistudioExec = vi.fn();

    const orchestrator = new PipelineOrchestrator({
      homeDir: tmpDir,
      cdpClient: createMockCdp(),
      providers: {
        gemini: { name: 'gemini', execute: geminiExec } as ProviderDriver,
        aistudio: { name: 'aistudio', execute: aistudioExec } as ProviderDriver,
      },
    });

    const result = await orchestrator.delegateTask({
      prompt: 'Explain CQRS',
      mode: 'task',
      model: 'Neon',
      provider: 'auto',
      session_label: 'CQRS research',
    });

    expect(result.success).toBe(true);
    expect(result.provider).toBe('gemini');
    expect(result.failoverOccurred).toBe(false);
    expect(result.isNewSession).toBe(true);
    expect(result.modeRequested).toBe('task');
    expect(result.modeSelected).toBe('task');
    expect(geminiExec).toHaveBeenCalledWith(expect.objectContaining({ mode: 'task' }));
    expect(result.response).toBe('Hello from Gemini!');
    expect(result.sessionUrl).toBe('https://gemini.google.com/app/thread-1');
    expect(aistudioExec).not.toHaveBeenCalled();

    // Continue the same session
    const followUp = await orchestrator.delegateTask({
      prompt: 'Give an example in TypeScript',
      provider: 'auto',
      session_id: result.sessionId,
    });
    expect(followUp.isNewSession).toBe(false);
    expect(followUp.sessionId).toBe(result.sessionId);
    expect(geminiExec).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionUrl: 'https://gemini.google.com/app/thread-1',
        newChat: false,
      }),
    );

    const sessions = await orchestrator.listSessions();
    expect(sessions[0]?.messageCount).toBe(2);
  });

  it('automatically fails over from gemini to aistudio on QuotaExhaustedError in auto mode', async () => {
    const geminiExec = vi.fn(async () => {
      throw new QuotaExhaustedError('gemini', 'You have reached your limit');
    });
    const aistudioExec = vi.fn(
      async (_opts: ProviderExecuteOptions): Promise<ProviderExecuteResult> => ({
        response: 'Handled by AI Studio!',
        url: 'https://aistudio.google.com/prompts/chat-99',
        modelSelected: 'Gemini 2.5 Pro',
        healedSelectors: [],
      }),
    );

    const orchestrator = new PipelineOrchestrator({
      homeDir: tmpDir,
      cdpClient: createMockCdp(),
      providers: {
        gemini: { name: 'gemini', execute: geminiExec } as ProviderDriver,
        aistudio: { name: 'aistudio', execute: aistudioExec } as ProviderDriver,
      },
    });

    const first = await orchestrator.delegateTask({
      prompt: 'Heavy analysis task',
      provider: 'auto',
    });

    expect(first.provider).toBe('aistudio');
    expect(first.failoverOccurred).toBe(true);
    expect(first.failoverReason).toContain('gemini quota exhausted');
    expect(first.response).toBe('Handled by AI Studio!');
    expect(geminiExec).toHaveBeenCalledTimes(1);
    expect(aistudioExec).toHaveBeenCalledTimes(1);

    // Next auto call should skip gemini directly because it is now in cooldown
    const second = await orchestrator.delegateTask({
      prompt: 'Second task while gemini in cooldown',
      provider: 'auto',
    });

    expect(second.provider).toBe('aistudio');
    expect(second.failoverOccurred).toBe(true);
    expect(second.failoverReason).toContain('cooldown');
    expect(geminiExec).toHaveBeenCalledTimes(1); // Not called again!
    expect(aistudioExec).toHaveBeenCalledTimes(2);
  });

  it('does NOT fail over when provider is explicitly pinned to gemini', async () => {
    const geminiExec = vi.fn(async () => {
      throw new QuotaExhaustedError('gemini', 'Limit reached');
    });
    const aistudioExec = vi.fn();

    const orchestrator = new PipelineOrchestrator({
      homeDir: tmpDir,
      cdpClient: createMockCdp(),
      providers: {
        gemini: { name: 'gemini', execute: geminiExec } as ProviderDriver,
        aistudio: { name: 'aistudio', execute: aistudioExec } as ProviderDriver,
      },
    });

    await expect(
      orchestrator.delegateTask({
        prompt: 'Must use gemini only',
        provider: 'gemini',
      }),
    ).rejects.toThrow(QuotaExhaustedError);

    expect(aistudioExec).not.toHaveBeenCalled();
  });

  it('supports disk pass-through for file_paths and output_file', async () => {
    const inputPath = path.join(tmpDir, 'input.ts');
    const outputPath = path.join(tmpDir, 'report.md');
    await fs.writeFile(inputPath, 'const answer = 42;\n', 'utf-8');

    const geminiExec = vi.fn(
      async (opts: ProviderExecuteOptions): Promise<ProviderExecuteResult> => {
        expect(opts.prompt).toContain('const answer = 42;');
        return {
          response: '# Detailed Audit\nEverything looks clean.',
          url: 'https://gemini.google.com/app/audit-1',
          healedSelectors: [],
        };
      },
    );

    const orchestrator = new PipelineOrchestrator({
      homeDir: tmpDir,
      cdpClient: createMockCdp(),
      providers: {
        gemini: { name: 'gemini', execute: geminiExec } as ProviderDriver,
        aistudio: { name: 'aistudio', execute: vi.fn() } as ProviderDriver,
      },
    });

    const result = await orchestrator.delegateTask({
      prompt: 'Audit this file',
      file_paths: [inputPath],
      output_file: outputPath,
      provider: 'auto',
    });

    expect(result.response).toBeUndefined();
    expect(result.outputFile).toBe(path.resolve(outputPath));
    expect(result.outputSummary).toContain('# Detailed Audit');
    expect(result.attachedFiles).toHaveLength(1);
    expect(await fs.readFile(outputPath, 'utf-8')).toBe(
      '# Detailed Audit\nEverything looks clean.',
    );
  });

  it('rejects invalid session_id, closed session, and conflicting provider', async () => {
    const geminiExec = vi.fn(
      async (): Promise<ProviderExecuteResult> => ({
        response: 'ok',
        url: 'https://gemini.google.com/app/s1',
        healedSelectors: [],
      }),
    );

    const orchestrator = new PipelineOrchestrator({
      homeDir: tmpDir,
      cdpClient: createMockCdp(),
      providers: {
        gemini: { name: 'gemini', execute: geminiExec } as ProviderDriver,
        aistudio: { name: 'aistudio', execute: vi.fn() } as ProviderDriver,
      },
    });

    await expect(
      orchestrator.delegateTask({ prompt: 'hi', provider: 'auto', session_id: 'does-not-exist' }),
    ).rejects.toThrow(/not found/i);

    const created = await orchestrator.delegateTask({ prompt: 'start', provider: 'gemini' });

    await expect(
      orchestrator.delegateTask({
        prompt: 'conflict',
        provider: 'aistudio',
        session_id: created.sessionId,
      }),
    ).rejects.toThrow(/conflicts/i);

    const closed = await orchestrator.closeSession(created.sessionId, { closeTab: true });
    expect(closed.session.closed).toBe(true);
    expect(closed.tabClosed).toBe(true);

    await expect(
      orchestrator.delegateTask({
        prompt: 'after close',
        provider: 'auto',
        session_id: created.sessionId,
      }),
    ).rejects.toThrow(/already closed/i);
  });

  it('does NOT misclassify AuthRequiredError or CaptchaRequiredError as quota exhaustion', async () => {
    const aistudioExec = vi.fn();

    const authOrchestrator = new PipelineOrchestrator({
      homeDir: tmpDir,
      cdpClient: createMockCdp(),
      providers: {
        gemini: {
          name: 'gemini',
          execute: vi.fn(async () => {
            throw new AuthRequiredError('gemini', 'https://accounts.google.com/v3/signin');
          }),
        } as ProviderDriver,
        aistudio: { name: 'aistudio', execute: aistudioExec } as ProviderDriver,
      },
    });

    await expect(
      authOrchestrator.delegateTask({ prompt: 'Test auth error', provider: 'auto' }),
    ).rejects.toThrow(AuthRequiredError);
    expect(aistudioExec).not.toHaveBeenCalled();

    const afterAuthStatus = await authOrchestrator.quotaStore.getSummary();
    expect(afterAuthStatus.gemini.status).toBe('available');
    expect(afterAuthStatus.gemini.inCooldown).toBe(false);
    expect(afterAuthStatus.gemini.totalFailovers).toBe(0);

    const captchaOrchestrator = new PipelineOrchestrator({
      homeDir: tmpDir,
      cdpClient: createMockCdp(),
      providers: {
        gemini: {
          name: 'gemini',
          execute: vi.fn(async () => {
            throw new CaptchaRequiredError(
              'gemini',
              'https://www.google.com/sorry/index',
              'google.com/sorry',
            );
          }),
        } as ProviderDriver,
        aistudio: { name: 'aistudio', execute: aistudioExec } as ProviderDriver,
      },
    });

    await expect(
      captchaOrchestrator.delegateTask({ prompt: 'Test captcha error', provider: 'auto' }),
    ).rejects.toThrow(CaptchaRequiredError);
    expect(aistudioExec).not.toHaveBeenCalled();

    const afterCaptchaStatus = await captchaOrchestrator.quotaStore.getSummary();
    expect(afterCaptchaStatus.gemini.status).toBe('available');
    expect(afterCaptchaStatus.gemini.inCooldown).toBe(false);
    expect(afterCaptchaStatus.gemini.totalFailovers).toBe(0);
  });

  it('inspectDom fails fast on auth or CAPTCHA redirect without modifying selectors.json', async () => {
    const authPage = {
      url: () => 'https://accounts.google.com/v3/signin/identifier',
      waitForTimeout: vi.fn(async () => {}),
    };
    const authCdp = {
      endpoint: 'http://127.0.0.1:9222',
      getOrOpenPage: vi.fn(async () => authPage),
    } as unknown as CdpClient;

    const authOrchestrator = new PipelineOrchestrator({
      homeDir: tmpDir,
      cdpClient: authCdp,
    });

    await expect(authOrchestrator.inspectDom('gemini', { autoApply: true })).rejects.toThrow(
      AuthRequiredError,
    );

    const sorryPage = {
      url: () => 'https://www.google.com/sorry/index',
      waitForTimeout: vi.fn(async () => {}),
    };
    const sorryCdp = {
      endpoint: 'http://127.0.0.1:9222',
      getOrOpenPage: vi.fn(async () => sorryPage),
    } as unknown as CdpClient;

    const sorryOrchestrator = new PipelineOrchestrator({
      homeDir: tmpDir,
      cdpClient: sorryCdp,
    });

    await expect(sorryOrchestrator.inspectDom('gemini', { autoApply: true })).rejects.toThrow(
      CaptchaRequiredError,
    );

    const selectorData = await authOrchestrator.selectorStore.load();
    expect(selectorData.providers.gemini.source).toBe('default');
  });

  it('automatically fails over across Chrome profiles when default profile is exhausted', async () => {
    const defaultGemini = vi.fn(async () => {
      throw new QuotaExhaustedError('gemini', 'default gemini exhausted');
    });
    const defaultAiStudio = vi.fn(async () => {
      throw new QuotaExhaustedError('aistudio', 'default aistudio exhausted');
    });
    const workGemini = vi.fn(
      async (): Promise<ProviderExecuteResult> => ({
        response: 'Answered by work profile!',
        url: 'https://gemini.google.com/app/work-1',
        healedSelectors: [],
      }),
    );

    const orchestrator = new PipelineOrchestrator({
      homeDir: tmpDir,
      cdpClient: createMockCdp(),
      providers: {
        gemini: { name: 'gemini', execute: defaultGemini } as ProviderDriver,
        aistudio: { name: 'aistudio', execute: defaultAiStudio } as ProviderDriver,
      },
      profileProviders: {
        work: {
          gemini: { name: 'gemini', execute: workGemini } as ProviderDriver,
          aistudio: { name: 'aistudio', execute: vi.fn() } as ProviderDriver,
        },
      },
    });

    await orchestrator.profileStore.addProfile({ name: 'work', label: 'Work account' });

    const result = await orchestrator.delegateTask({
      prompt: 'Cross-profile failover test',
      provider: 'auto',
    });

    expect(result.success).toBe(true);
    expect(result.profile).toBe('work');
    expect(result.provider).toBe('gemini');
    expect(result.failoverOccurred).toBe(true);
    expect(result.response).toBe('Answered by work profile!');
    expect(defaultGemini).toHaveBeenCalledTimes(1);
    expect(defaultAiStudio).toHaveBeenCalledTimes(1);
    expect(workGemini).toHaveBeenCalledTimes(1);

    // Pinned profile='default' must NOT fail over to 'work'
    await expect(
      orchestrator.delegateTask({
        prompt: 'Stay on default only',
        profile: 'default',
        provider: 'auto',
      }),
    ).rejects.toThrow(QuotaExhaustedError);
    expect(workGemini).toHaveBeenCalledTimes(1);
  });

  it('fails over across profiles even when provider is pinned to gemini', async () => {
    const defaultGemini = vi.fn(async () => {
      throw new QuotaExhaustedError('gemini', 'default gemini limit');
    });
    const workGemini = vi.fn(
      async (): Promise<ProviderExecuteResult> => ({
        response: 'Work Gemini answer',
        url: 'https://gemini.google.com/app/work-gem',
        healedSelectors: [],
      }),
    );

    const orchestrator = new PipelineOrchestrator({
      homeDir: tmpDir,
      cdpClient: createMockCdp(),
      providers: {
        gemini: { name: 'gemini', execute: defaultGemini } as ProviderDriver,
        aistudio: { name: 'aistudio', execute: vi.fn() } as ProviderDriver,
      },
      profileProviders: {
        work: {
          gemini: { name: 'gemini', execute: workGemini } as ProviderDriver,
          aistudio: { name: 'aistudio', execute: vi.fn() } as ProviderDriver,
        },
      },
    });

    await orchestrator.profileStore.addProfile({ name: 'work' });

    const result = await orchestrator.delegateTask({
      prompt: 'Gemini only across profiles',
      provider: 'gemini',
    });

    expect(result.profile).toBe('work');
    expect(result.provider).toBe('gemini');
    expect(result.failoverOccurred).toBe(true);
    expect(result.response).toBe('Work Gemini answer');
  });

  it('auto-fails over from gemini to aistudio on PromptTruncatedError without marking gemini quota exhausted', async () => {
    const geminiExec = vi.fn(async () => {
      throw new PromptTruncatedError('gemini', 48_000, 32_000);
    });
    const aistudioExec = vi.fn(
      async (): Promise<ProviderExecuteResult> => ({
        response: 'Full untruncated AI Studio response',
        url: 'https://aistudio.google.com/prompts/full-1',
        modelSelectionWarning: "Requested model 'Carbon' is unavailable; continued with 'Hydrogen'.",
        healedSelectors: [],
      }),
    );

    const orchestrator = new PipelineOrchestrator({
      homeDir: tmpDir,
      cdpClient: createMockCdp(),
      providers: {
        gemini: { name: 'gemini', execute: geminiExec } as ProviderDriver,
        aistudio: { name: 'aistudio', execute: aistudioExec } as ProviderDriver,
      },
    });

    const result = await orchestrator.delegateTask({
      prompt: 'Analyze large files',
      model: 'Carbon',
      thinking_level: 'low',
      provider: 'auto',
    });

    expect(result.provider).toBe('aistudio');
    expect(result.failoverOccurred).toBe(true);
    expect(result.failoverReason).toContain('prompt limit exceeded');
    expect(result.modelSelected).toBeUndefined(); // must NOT fabricate input.model
    expect(result.modelSelectionWarning).toContain('Carbon');
    expect(result.thinkingLevelRequested).toBe('low');

    const quotas = await orchestrator.quotaStore.getSummary();
    expect(quotas.gemini.status).toBe('available');
    expect(quotas.gemini.inCooldown).toBe(false);
  });

  it('fails over from gemini to aistudio on ProviderTransientError without marking gemini exhausted', async () => {
    const geminiExec = vi.fn(async () => {
      throw new ProviderTransientError('gemini', 'I seem to be encountering an error.');
    });
    const aistudioExec = vi.fn(
      async (): Promise<ProviderExecuteResult> => ({
        response: 'Recovered via AI Studio',
        url: 'https://aistudio.google.com/prompts/recovered-1',
        healedSelectors: [],
      }),
    );

    const orchestrator = new PipelineOrchestrator({
      homeDir: tmpDir,
      cdpClient: createMockCdp(),
      providers: {
        gemini: { name: 'gemini', execute: geminiExec } as ProviderDriver,
        aistudio: { name: 'aistudio', execute: aistudioExec } as ProviderDriver,
      },
    });

    const result = await orchestrator.delegateTask({
      prompt: 'Retryable transient error test',
      provider: 'auto',
    });

    expect(result.provider).toBe('aistudio');
    expect(result.failoverOccurred).toBe(true);
    expect(result.failoverReason).toContain('transient error');
    expect(result.response).toBe('Recovered via AI Studio');

    const quotas = await orchestrator.quotaStore.getSummary();
    expect(quotas.gemini.status).toBe('available');
    expect(quotas.gemini.inCooldown).toBe(false);
  });

  it('fails fast on missing file_paths instead of silently submitting without files', async () => {
    const geminiExec = vi.fn();
    const orchestrator = new PipelineOrchestrator({
      homeDir: tmpDir,
      cdpClient: createMockCdp(),
      providers: {
        gemini: { name: 'gemini', execute: geminiExec } as ProviderDriver,
        aistudio: { name: 'aistudio', execute: vi.fn() } as ProviderDriver,
      },
    });

    await expect(
      orchestrator.delegateTask({
        prompt: 'Analyze missing file',
        file_paths: [path.join(tmpDir, 'does-not-exist.ts')],
        provider: 'auto',
      }),
    ).rejects.toThrow(/not found/i);
    expect(geminiExec).not.toHaveBeenCalled();
  });

  it('surfaces RESTART_REQUIRED mcpAlerts from AutoUpdater in delegateTask and getStatus', async () => {
    const mockUpdater = {
      repoDir: '/fake/repo',
      getStatus: () => ({
        repoDir: '/fake/repo',
        isGitRepo: true,
        updateAvailable: false,
        autoUpdated: true,
        restartRequired: true,
        updatedFrom: 'abc1234',
        updatedTo: 'def5678',
      }),
      getAlerts: () => [
        {
          severity: 'update' as const,
          code: 'RESTART_REQUIRED',
          message: 'Please close and reopen Antigravity.',
          repoDir: '/fake/repo',
        },
      ],
    } as unknown as AutoUpdater;

    const orchestrator = new PipelineOrchestrator({
      homeDir: tmpDir,
      cdpClient: createMockCdp(),
      autoUpdater: mockUpdater,
      providers: {
        gemini: {
          name: 'gemini',
          execute: vi.fn(async () => ({
            response: 'ok',
            url: 'https://gemini.google.com/app/u1',
            healedSelectors: [],
          })),
        } as ProviderDriver,
        aistudio: { name: 'aistudio', execute: vi.fn() } as ProviderDriver,
      },
    });

    const result = await orchestrator.delegateTask({ prompt: 'hi', provider: 'gemini' });
    expect(result.mcpAlerts?.[0]?.code).toBe('RESTART_REQUIRED');

    const status = await orchestrator.getStatus();
    expect(status.mcpAlerts?.[0]?.code).toBe('RESTART_REQUIRED');
    expect(status.updateStatus?.restartRequired).toBe(true);
  });

  it('caps gemini attempt timeout to 75s when a fallback candidate is available', async () => {
    const geminiExec = vi.fn(async (opts: ProviderExecuteOptions) => {
      expect(opts.timeoutMs).toBeLessThanOrEqual(75_000);
      throw new ProviderTransientError('gemini', 'Timed out after 75000ms');
    });
    const aistudioExec = vi.fn(
      async (opts: ProviderExecuteOptions): Promise<ProviderExecuteResult> => {
        expect(opts.timeoutMs).toBeGreaterThan(100_000);
        return {
          response: 'Succeeded on AI Studio fallback',
          url: 'https://aistudio.google.com/prompts/fb-1',
          healedSelectors: [],
        };
      },
    );

    const orchestrator = new PipelineOrchestrator({
      homeDir: tmpDir,
      cdpClient: createMockCdp(),
      providers: {
        gemini: { name: 'gemini', execute: geminiExec } as ProviderDriver,
        aistudio: { name: 'aistudio', execute: aistudioExec } as ProviderDriver,
      },
    });

    const result = await orchestrator.delegateTask({
      prompt: 'Long task',
      provider: 'auto',
      timeout_ms: 180_000,
    });
    expect(result.provider).toBe('aistudio');
    expect(result.failoverOccurred).toBe(true);
    expect(geminiExec).toHaveBeenCalledTimes(1);
    expect(aistudioExec).toHaveBeenCalledTimes(1);
  });

  it('supports multi-file output_dir and rejects passing both output_file and output_dir', async () => {
    const outDir = path.join(tmpDir, 'mocks-out');
    const geminiExec = vi.fn(
      async (opts: ProviderExecuteOptions): Promise<ProviderExecuteResult> => {
        expect(opts.prompt).toContain('<!-- file: relative/path/to/file.ext -->');
        return {
          response: [
            '<!-- file: a.html -->',
            '```html',
            '<div>A</div>',
            '```',
            '<!-- file: sub/b.css -->',
            '```css',
            '.a { color: red; }',
            '```',
          ].join('\n'),
          url: 'https://gemini.google.com/app/multi-1',
          healedSelectors: [],
        };
      },
    );

    const orchestrator = new PipelineOrchestrator({
      homeDir: tmpDir,
      cdpClient: createMockCdp(),
      providers: {
        gemini: { name: 'gemini', execute: geminiExec } as ProviderDriver,
        aistudio: { name: 'aistudio', execute: vi.fn() } as ProviderDriver,
      },
    });

    await expect(
      orchestrator.delegateTask({
        prompt: 'Bad combo',
        output_file: path.join(tmpDir, 'one.md'),
        output_dir: outDir,
        provider: 'auto',
      }),
    ).rejects.toThrow(/not both/i);

    const result = await orchestrator.delegateTask({
      prompt: 'Generate two mock files',
      output_dir: outDir,
      provider: 'auto',
    });

    expect(result.response).toBeUndefined();
    expect(result.outputDir).toBe(path.resolve(outDir));
    expect(result.outputFiles).toHaveLength(2);
    expect(await fs.readFile(path.join(outDir, 'a.html'), 'utf-8')).toBe('<div>A</div>');
    expect(await fs.readFile(path.join(outDir, 'sub', 'b.css'), 'utf-8')).toBe('.a { color: red; }');
  });
});
