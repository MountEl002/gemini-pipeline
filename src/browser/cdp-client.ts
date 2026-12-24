import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { PROVIDER_HOSTNAMES, PROVIDER_URLS } from '../config/default-selectors.js';
import { getPipelinePaths } from '../config/paths.js';
import type { ProviderName, TabSummary } from '../types.js';
import { launchChrome } from './chrome-launcher.js';

export function detectProviderFromUrl(url: string): ProviderName | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.includes(PROVIDER_HOSTNAMES.gemini)) return 'gemini';
    if (parsed.hostname.includes(PROVIDER_HOSTNAMES.aistudio)) return 'aistudio';
  } catch {
    // ignore invalid URLs (e.g., about:blank)
  }
  return undefined;
}

export function normalizeUrlPath(url: string): string | null {
  try {
    const parsed = new URL(url);
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    return `${parsed.origin}${pathname}`;
  } catch {
    return null;
  }
}

function getStandardChromeUserDataDirs(): string[] {
  const dirs: string[] = [];
  const home = os.homedir();

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    dirs.push(
      path.join(localAppData, 'Google', 'Chrome', 'User Data'),
      path.join(localAppData, 'Chromium', 'User Data'),
      path.join(localAppData, 'Microsoft', 'Edge', 'User Data'),
    );
  } else if (process.platform === 'darwin') {
    dirs.push(
      path.join(home, 'Library', 'Application Support', 'Google', 'Chrome'),
      path.join(home, 'Library', 'Application Support', 'Chromium'),
      path.join(home, 'Library', 'Application Support', 'Microsoft Edge'),
    );
  } else {
    const configHome = process.env.XDG_CONFIG_HOME ?? path.join(home, '.config');
    dirs.push(
      path.join(configHome, 'google-chrome'),
      path.join(configHome, 'chromium'),
      path.join(configHome, 'microsoft-edge'),
    );
  }

  return dirs;
}

function parsePortFromEndpoint(endpoint: string): number | null {
  try {
    const parsed = new URL(endpoint);
    if (parsed.port) {
      const p = Number.parseInt(parsed.port, 10);
      if (!Number.isNaN(p) && p > 0 && p <= 65535) return p;
    }
  } catch {
    // ignore invalid URL
  }
  return null;
}

/**
 * Discovers Chrome's modern remote debugging WebSocket URL (`chrome://inspect/#remote-debugging`)
 * by reading `DevToolsActivePort` from extra/pipeline profile directories and standard OS browser paths.
 * Prefers a candidate whose port matches `endpoint`.
 */
export async function resolveDevToolsActivePortWsUrl(
  endpoint: string,
  extraProfileDirs: string[] = [],
): Promise<string | null> {
  const desiredPort = parsePortFromEndpoint(endpoint);
  const candidateDirs = Array.from(
    new Set([...extraProfileDirs, ...getStandardChromeUserDataDirs()]),
  );

  let firstValid: string | null = null;

  for (const dir of candidateDirs) {
    const dtpPath = path.join(dir, 'DevToolsActivePort');
    try {
      const raw = await fs.readFile(dtpPath, 'utf-8');
      const lines = raw
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      if (lines.length < 2) continue;

      const port = Number.parseInt(lines[0]!, 10);
      const wsPath = lines[1]!;
      if (Number.isNaN(port) || port < 1 || port > 65535) continue;
      if (!wsPath.startsWith('/')) continue;

      const wsUrl = `ws://127.0.0.1:${port}${wsPath}`;
      if (desiredPort !== null && port === desiredPort) {
        return wsUrl;
      }
      if (!firstValid) {
        firstValid = wsUrl;
      }
    } catch {
      // missing or unreadable DevToolsActivePort; continue
    }
  }

  return firstValid;
}

function shouldFallbackToDevToolsActivePort(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return (
    message.includes('try connecting via ws://') ||
    /Unexpected status 404\b/i.test(message)
  );
}

function isLocalhostHttpEndpoint(endpoint: string): { isLocal: boolean; port: number } | null {
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost') return null;
    const port = parsed.port ? Number.parseInt(parsed.port, 10) : parsed.protocol === 'https:' ? 443 : 80;
    if (Number.isNaN(port) || port < 1 || port > 65535) return null;
    return { isLocal: true, port };
  } catch {
    return null;
  }
}

function isConnectionRefusedError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return (
    /ECONNREFUSED|fetch failed|Failed to connect|could not connect|ERR_CONNECTION_REFUSED/i.test(
      message,
    )
  );
}

export interface CdpClientOptions {
  connectTimeoutMs?: number;
  autoLaunch?: boolean;
  profileDir?: string;
  launchChromeFn?: typeof launchChrome;
  connectOverCdpFn?: (endpointURL: string, options?: { timeout?: number }) => Promise<Browser>;
}

function isBaseProviderUrl(url: string): boolean {
  const norm = normalizeUrlPath(url);
  if (!norm) return false;
  return (
    norm === normalizeUrlPath(PROVIDER_URLS.gemini) ||
    norm === normalizeUrlPath(PROVIDER_URLS.aistudio)
  );
}

function findMatchingPage(pages: Page[], targetUrl: string): Page | undefined {
  const exact = pages.find((p) => p.url() === targetUrl);
  if (exact) return exact;

  // Only use normalized origin+pathname fallback for specific thread URLs (not generic base URLs)
  if (isBaseProviderUrl(targetUrl)) return undefined;

  const targetNorm = normalizeUrlPath(targetUrl);
  if (!targetNorm) return undefined;

  return pages.find((p) => normalizeUrlPath(p.url()) === targetNorm);
}

export class CdpClient {
  private browser: Browser | null = null;
  private resolvedEndpoint: string;
  private readonly connectTimeoutMs: number;
  private readonly autoLaunch: boolean;
  private readonly profileDir: string;
  private readonly launchChromeFn: typeof launchChrome;
  private readonly connectOverCdpFn: (
    endpointURL: string,
    options?: { timeout?: number },
  ) => Promise<Browser>;

  constructor(
    public readonly endpoint: string,
    options?: CdpClientOptions,
  ) {
    this.resolvedEndpoint = endpoint;
    this.connectTimeoutMs = options?.connectTimeoutMs ?? 60_000;
    this.autoLaunch =
      options?.autoLaunch ?? process.env.GEMINI_PIPELINE_AUTO_LAUNCH !== 'false';
    this.profileDir = options?.profileDir ?? getPipelinePaths().chromeProfileDir;
    this.launchChromeFn = options?.launchChromeFn ?? launchChrome;
    this.connectOverCdpFn =
      options?.connectOverCdpFn ?? ((url, opts) => chromium.connectOverCDP(url, opts));
  }

  getActiveEndpoint(): string {
    return this.resolvedEndpoint;
  }

  async connect(opts?: { autoLaunch?: boolean }): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) {
      return this.browser;
    }

    const shouldAutoLaunch = opts?.autoLaunch ?? this.autoLaunch;
    const isHttpEndpoint = /^https?:\/\//i.test(this.endpoint);
    try {
      this.browser = await this.connectOverCdpFn(this.endpoint, {
        timeout: this.connectTimeoutMs,
      });
      this.resolvedEndpoint = this.endpoint;
    } catch (err) {
      if (isHttpEndpoint && shouldFallbackToDevToolsActivePort(err)) {
        const wsUrl = await resolveDevToolsActivePortWsUrl(this.endpoint, [this.profileDir]);
        if (wsUrl) {
          this.browser = await this.connectOverCdpFn(wsUrl, {
            timeout: this.connectTimeoutMs,
          });
          this.resolvedEndpoint = wsUrl;
        } else {
          throw err;
        }
      } else if (shouldAutoLaunch && isConnectionRefusedError(err)) {
        const local = isLocalhostHttpEndpoint(this.endpoint);
        if (local) {
          await this.launchChromeFn({
            port: local.port,
            userDataDir: this.profileDir,
            openUrls: [],
            waitForReadyMs: 15_000,
          });
          this.browser = await this.connectOverCdpFn(this.endpoint, {
            timeout: this.connectTimeoutMs,
          });
          this.resolvedEndpoint = this.endpoint;
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }

    this.browser.on('disconnected', () => {
      this.browser = null;
    });
    return this.browser;
  }

  async disconnect(): Promise<void> {
    if (this.browser) {
      try {
        await this.browser.close();
      } catch {
        // ignore disconnect errors
      }
      this.browser = null;
    }
  }

  async getDefaultContext(): Promise<BrowserContext> {
    const browser = await this.connect();
    const contexts = browser.contexts();
    if (contexts.length > 0 && contexts[0]) {
      return contexts[0];
    }
    return browser.newContext();
  }

  async listPages(opts?: { autoLaunch?: boolean }): Promise<Page[]> {
    const browser = await this.connect(opts);
    const pages: Page[] = [];
    for (const ctx of browser.contexts()) {
      for (const page of ctx.pages()) {
        if (!page.isClosed()) {
          pages.push(page);
        }
      }
    }
    return pages;
  }

  async listTabs(opts?: { autoLaunch?: boolean }): Promise<TabSummary[]> {
    const pages = await this.listPages(opts);
    return Promise.all(
      pages.map(async (page) => {
        const url = page.url();
        let title = '';
        try {
          title = await page.title();
        } catch {
          title = '';
        }
        return {
          url,
          title,
          provider: detectProviderFromUrl(url),
        };
      }),
    );
  }

  /**
   * Acquires a page for a provider:
   * - If `targetUrl` is provided, tries to reuse a tab already on that URL, or opens/navigates a tab to it.
   * - If `newChat` is true, opens a fresh tab (or navigates) to the provider's base new-chat URL.
   * - Otherwise reuses an existing provider tab if available, or opens a new one.
   */
  async getOrOpenPage(
    provider: ProviderName,
    options?: { targetUrl?: string; newChat?: boolean },
  ): Promise<Page> {
    const pages = await this.listPages();
    const baseUrl = PROVIDER_URLS[provider];

    if (options?.targetUrl) {
      const matched = findMatchingPage(pages, options.targetUrl);
      if (matched) {
        await matched.bringToFront().catch(() => {});
        return matched;
      }

      const context = await this.getDefaultContext();
      const page = await context.newPage();
      await page.goto(options.targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.bringToFront().catch(() => {});
      return page;
    }

    if (options?.newChat) {
      // 1. Warm tab reuse: check ALL open base new-chat tabs for a clean one (0 turns), failing closed on evaluate error
      const baseTabs = pages.filter(
        (p) => detectProviderFromUrl(p.url()) === provider && isBaseProviderUrl(p.url()),
      );
      for (const warmBase of baseTabs) {
        let turnCount = 0;
        if (typeof warmBase.evaluate === 'function') {
          turnCount = await warmBase
            .evaluate(
              () =>
                document.querySelectorAll(
                  'ms-chat-turn, section[data-test-id="model-response"], model-response',
                ).length,
            )
            .catch(() => 1);
        }
        if (turnCount === 0) {
          await warmBase.bringToFront().catch(() => {});
          return warmBase;
        }
      }

      // 2. Cap open tabs per provider (>= 4) by recycling the oldest tab instead of leaking tabs indefinitely
      const providerTabs = pages.filter((p) => detectProviderFromUrl(p.url()) === provider);
      if (providerTabs.length >= 4 && providerTabs[0]) {
        const recycled = providerTabs[0];
        await recycled.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await recycled.bringToFront().catch(() => {});
        return recycled;
      }

      const context = await this.getDefaultContext();
      const page = await context.newPage();
      await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.bringToFront().catch(() => {});
      return page;
    }

    const existing = pages.find((p) => detectProviderFromUrl(p.url()) === provider);
    if (existing) {
      await existing.bringToFront().catch(() => {});
      return existing;
    }

    const context = await this.getDefaultContext();
    const page = await context.newPage();
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.bringToFront().catch(() => {});
    return page;
  }

  async closeTabByUrl(url: string): Promise<boolean> {
    const pages = await this.listPages();
    const match = findMatchingPage(pages, url);
    if (!match) return false;
    await match.close();
    return true;
  }

  async checkConnection(): Promise<{ connected: boolean; error?: string; tabs: TabSummary[] }> {
    try {
      const tabs = await this.listTabs({ autoLaunch: false });
      return { connected: true, tabs };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { connected: false, error: message, tabs: [] };
    }
  }
}
