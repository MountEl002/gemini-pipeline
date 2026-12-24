import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { PROVIDER_URLS } from '../config/default-selectors.js';
import { DEFAULT_CDP_PORT } from '../config/paths.js';

export interface LaunchChromeOptions {
  port?: number;
  userDataDir: string;
  chromePath?: string;
  openUrls?: string[];
  waitForReadyMs?: number;
}

export interface LaunchChromeResult {
  chromePath: string;
  port: number;
  endpoint: string;
  userDataDir: string;
  pid?: number;
  alreadyRunning: boolean;
  ready: boolean;
}

export function getCandidateChromePaths(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA ?? '';
    const programFiles = env.PROGRAMFILES ?? 'C:\\Program Files';
    const programFilesX86 = env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)';
    return [
      path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      localAppData ? path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
      path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ].filter(Boolean);
  }

  if (platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ];
  }

  return [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
  ];
}

export function findChromeExecutable(
  explicitPath?: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (explicitPath) {
    return fs.existsSync(explicitPath) ? explicitPath : null;
  }
  const envPath = env.CHROME_PATH ?? env.GEMINI_PIPELINE_CHROME_PATH;
  if (envPath && fs.existsSync(envPath)) {
    return envPath;
  }

  for (const candidate of getCandidateChromePaths(platform, env)) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export async function isCdpEndpointReady(endpoint: string, timeoutMs = 1500): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `${endpoint.replace(/\/$/, '')}/json/version`;
    const res = await fetch(url, { signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function isLocalPortInUse(port: number, timeoutMs = 800): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let settled = false;
    const finish = (result: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

export function buildChromeArgs(options: {
  port: number;
  userDataDir: string;
  openUrls?: string[];
}): string[] {
  const args = [
    `--remote-debugging-port=${options.port}`,
    `--user-data-dir=${options.userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
  ];

  const urls = options.openUrls ?? [PROVIDER_URLS.gemini, PROVIDER_URLS.aistudio];
  for (const url of urls) {
    if (url.trim()) {
      args.push(url.trim());
    }
  }
  return args;
}

export async function launchChrome(options: LaunchChromeOptions): Promise<LaunchChromeResult> {
  const port = options.port ?? DEFAULT_CDP_PORT;
  const endpoint = `http://127.0.0.1:${port}`;
  const waitForReadyMs = options.waitForReadyMs ?? 15000;

  if (await isCdpEndpointReady(endpoint)) {
    return {
      chromePath: options.chromePath ?? 'already-running',
      port,
      endpoint,
      userDataDir: options.userDataDir,
      alreadyRunning: true,
      ready: true,
    };
  }

  if (await isLocalPortInUse(port)) {
    throw new Error(
      `Port ${port} is already in use by another process that is not exposing a standard CDP /json/version endpoint. Choose a free port (e.g. --port ${DEFAULT_CDP_PORT}) or close the conflicting process.`,
    );
  }

  const chromePath = findChromeExecutable(options.chromePath);
  if (!chromePath) {
    throw new Error(
      'Could not locate Google Chrome or Chromium executable. Pass --chrome-path or set CHROME_PATH.',
    );
  }

  await fsPromises.mkdir(options.userDataDir, { recursive: true });
  const args = buildChromeArgs({
    port,
    userDataDir: options.userDataDir,
    openUrls: options.openUrls,
  });

  const child = spawn(chromePath, args, {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();

  const deadline = Date.now() + waitForReadyMs;
  let ready = false;
  while (Date.now() < deadline) {
    if (await isCdpEndpointReady(endpoint, 1000)) {
      ready = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  return {
    chromePath,
    port,
    endpoint,
    userDataDir: options.userDataDir,
    pid: child.pid,
    alreadyRunning: false,
    ready,
  };
}
