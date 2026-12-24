import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CdpClient, resolveDevToolsActivePortWsUrl } from '../src/browser/cdp-client.js';
import { PROVIDER_URLS } from '../src/config/default-selectors.js';

function createMockPage(url: string): Page {
  return {
    url: () => url,
    isClosed: () => false,
    goto: vi.fn(async () => {}),
    bringToFront: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    title: vi.fn(async () => 'Mock Page'),
  } as unknown as Page;
}

describe('CdpClient & DevToolsActivePort discovery', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gemini-pipeline-cdp-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('parses a valid DevToolsActivePort file into a ws:// URL', async () => {
    const profileDir = path.join(tmpDir, 'profile-a');
    await fs.mkdir(profileDir, { recursive: true });
    await fs.writeFile(
      path.join(profileDir, 'DevToolsActivePort'),
      '9222\n/devtools/browser/abc-123\n',
      'utf-8',
    );

    const wsUrl = await resolveDevToolsActivePortWsUrl('http://127.0.0.1:9222', [profileDir]);
    expect(wsUrl).toBe('ws://127.0.0.1:9222/devtools/browser/abc-123');
  });

  it('prefers the DevToolsActivePort file whose port matches the requested endpoint', async () => {
    const otherDir = path.join(tmpDir, 'profile-other');
    const matchingDir = path.join(tmpDir, 'profile-match');
    await fs.mkdir(otherDir, { recursive: true });
    await fs.mkdir(matchingDir, { recursive: true });

    await fs.writeFile(
      path.join(otherDir, 'DevToolsActivePort'),
      '9333\n/devtools/browser/other\n',
      'utf-8',
    );
    await fs.writeFile(
      path.join(matchingDir, 'DevToolsActivePort'),
      '9222\n/devtools/browser/match\n',
      'utf-8',
    );

    const wsUrl = await resolveDevToolsActivePortWsUrl('http://127.0.0.1:9222', [
      otherDir,
      matchingDir,
    ]);
    expect(wsUrl).toBe('ws://127.0.0.1:9222/devtools/browser/match');
  });

  it('ignores missing or malformed DevToolsActivePort files', async () => {
    const corruptDir = path.join(tmpDir, 'profile-corrupt');
    const missingDir = path.join(tmpDir, 'profile-missing');
    await fs.mkdir(corruptDir, { recursive: true });
    await fs.writeFile(
      path.join(corruptDir, 'DevToolsActivePort'),
      'not-a-port\nno-leading-slash\n',
      'utf-8',
    );

    const wsUrl = await resolveDevToolsActivePortWsUrl('http://127.0.0.1:9222', [
      corruptDir,
      missingDir,
    ]);
    // Either null or a valid ws:// from a real Chrome running on the host
    if (wsUrl !== null) {
      expect(wsUrl).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\//);
    } else {
      expect(wsUrl).toBeNull();
    }
  });

  it('automatically opens Gemini and AI Studio tabs when none are open', async () => {
    const createdPages: Page[] = [];
    const context = {
      pages: () => createdPages,
      newPage: vi.fn(async () => {
        const page = createMockPage('about:blank');
        createdPages.push(page);
        return page;
      }),
    } as unknown as BrowserContext;

    const browser = {
      isConnected: () => true,
      contexts: () => [context],
      on: vi.fn(),
      close: vi.fn(async () => {}),
    } as unknown as Browser;

    const client = new CdpClient('http://127.0.0.1:9222');
    // Inject connected mock browser
    (client as unknown as { browser: Browser }).browser = browser;

    const geminiPage = await client.getOrOpenPage('gemini');
    expect(geminiPage.goto).toHaveBeenCalledWith(PROVIDER_URLS.gemini, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });

    const aiStudioPage = await client.getOrOpenPage('aistudio');
    expect(aiStudioPage.goto).toHaveBeenCalledWith(PROVIDER_URLS.aistudio, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    expect(context.newPage).toHaveBeenCalledTimes(2);
  });

  it('reuses an existing open provider tab when newChat is false', async () => {
    const existingGemini = createMockPage('https://gemini.google.com/app');
    const context = {
      pages: () => [existingGemini],
      newPage: vi.fn(async () => createMockPage('about:blank')),
    } as unknown as BrowserContext;

    const browser = {
      isConnected: () => true,
      contexts: () => [context],
      on: vi.fn(),
      close: vi.fn(async () => {}),
    } as unknown as Browser;

    const client = new CdpClient('http://127.0.0.1:9222');
    (client as unknown as { browser: Browser }).browser = browser;

    const page = await client.getOrOpenPage('gemini', { newChat: false });
    expect(page).toBe(existingGemini);
    expect(existingGemini.bringToFront).toHaveBeenCalledTimes(1);
    expect(context.newPage).not.toHaveBeenCalled();
  });

  it('auto-launches dedicated Chrome on ECONNREFUSED and retries connect', async () => {
    const profileDir = path.join(tmpDir, 'auto-profile');
    const mockBrowser = {
      isConnected: () => true,
      contexts: () => [],
      on: vi.fn(),
      close: vi.fn(async () => {}),
    } as unknown as Browser;

    const launchChromeFn = vi.fn(async () => ({
      chromePath: 'chrome',
      port: 9333,
      endpoint: 'http://127.0.0.1:9333',
      userDataDir: profileDir,
      alreadyRunning: false,
      ready: true,
    }));

    const connectOverCdpFn = vi
      .fn()
      .mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:9333'))
      .mockResolvedValueOnce(mockBrowser);

    const client = new CdpClient('http://127.0.0.1:9333', {
      autoLaunch: true,
      profileDir,
      launchChromeFn,
      connectOverCdpFn,
    });

    const browser = await client.connect();
    expect(browser).toBe(mockBrowser);
    expect(launchChromeFn).toHaveBeenCalledTimes(1);
    expect(launchChromeFn).toHaveBeenCalledWith({
      port: 9333,
      userDataDir: profileDir,
      openUrls: [],
      waitForReadyMs: 15_000,
    });
    expect(connectOverCdpFn).toHaveBeenCalledTimes(2);
    expect(client.getActiveEndpoint()).toBe('http://127.0.0.1:9333');
  });

  it('checkConnection does NOT auto-launch Chrome when not running', async () => {
    const launchChromeFn = vi.fn();
    const connectOverCdpFn = vi.fn(async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:9333');
    });

    const client = new CdpClient('http://127.0.0.1:9333', {
      autoLaunch: true,
      profileDir: path.join(tmpDir, 'no-launch-profile'),
      launchChromeFn,
      connectOverCdpFn,
    });

    const status = await client.checkConnection();
    expect(status.connected).toBe(false);
    expect(status.error).toContain('ECONNREFUSED');
    expect(launchChromeFn).not.toHaveBeenCalled();
  });

  it('reuses a warm base new-chat tab instead of leaking a new tab on newChat: true', async () => {
    const warmGemini = createMockPage('https://gemini.google.com/app');
    const context = {
      pages: () => [warmGemini],
      newPage: vi.fn(async () => createMockPage('about:blank')),
    } as unknown as BrowserContext;

    const browser = {
      isConnected: () => true,
      contexts: () => [context],
      on: vi.fn(),
      close: vi.fn(async () => {}),
    } as unknown as Browser;

    const client = new CdpClient('http://127.0.0.1:9333');
    (client as unknown as { browser: Browser }).browser = browser;

    const page = await client.getOrOpenPage('gemini', { newChat: true });
    expect(page).toBe(warmGemini);
    expect(context.newPage).not.toHaveBeenCalled();
    expect(warmGemini.bringToFront).toHaveBeenCalledTimes(1);
  });

  it('does NOT reuse a dirty warm base tab that already has chat turns', async () => {
    const dirtyBaseTab = createMockPage('https://aistudio.google.com/prompts/new_chat');
    (dirtyBaseTab as unknown as { evaluate: () => Promise<number> }).evaluate = vi.fn(async () => 2);
    const freshTab = createMockPage('about:blank');

    const context = {
      pages: () => [dirtyBaseTab],
      newPage: vi.fn(async () => freshTab),
    } as unknown as BrowserContext;

    const browser = {
      isConnected: () => true,
      contexts: () => [context],
      on: vi.fn(),
      close: vi.fn(async () => {}),
    } as unknown as Browser;

    const client = new CdpClient('http://127.0.0.1:9333');
    (client as unknown as { browser: Browser }).browser = browser;

    const page = await client.getOrOpenPage('aistudio', { newChat: true });
    expect(page).toBe(freshTab);
    expect(context.newPage).toHaveBeenCalledTimes(1);
  });

  it('skips dirty/errored first base tab and reuses a clean second base tab', async () => {
    const dirtyTab = createMockPage('https://gemini.google.com/app');
    (dirtyTab as unknown as { evaluate: () => Promise<number> }).evaluate = vi.fn(async () => {
      throw new Error('Execution context destroyed');
    });
    const cleanSecondTab = createMockPage('https://gemini.google.com/app');
    (cleanSecondTab as unknown as { evaluate: () => Promise<number> }).evaluate = vi.fn(
      async () => 0,
    );

    const context = {
      pages: () => [dirtyTab, cleanSecondTab],
      newPage: vi.fn(async () => createMockPage('about:blank')),
    } as unknown as BrowserContext;

    const browser = {
      isConnected: () => true,
      contexts: () => [context],
      on: vi.fn(),
      close: vi.fn(async () => {}),
    } as unknown as Browser;

    const client = new CdpClient('http://127.0.0.1:9333');
    (client as unknown as { browser: Browser }).browser = browser;

    const page = await client.getOrOpenPage('gemini', { newChat: true });
    expect(page).toBe(cleanSecondTab);
    expect(context.newPage).not.toHaveBeenCalled();
  });
});
