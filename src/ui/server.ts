import { spawn } from 'node:child_process';
import http from 'node:http';
import { isCdpEndpointReady, launchChrome } from '../browser/chrome-launcher.js';
import { DEFAULT_CDP_PORT, getPipelinePaths } from '../config/paths.js';
import { ProfileStore } from '../state/profile-store.js';
import { QuotaStore } from '../state/quota-store.js';
import { SessionStore } from '../state/session-store.js';
import { renderDashboardHtml } from './dashboard-html.js';

export interface ProfileUiServerOptions {
  homeDir?: string;
  launchChromeFn?: typeof launchChrome;
  checkCdpReadyFn?: typeof isCdpEndpointReady;
}

export interface StartProfileUiServerOptions extends ProfileUiServerOptions {
  port?: number;
  openBrowser?: boolean;
}

function sendJson(res: http.ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf-8').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Request body must be a JSON object.');
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    throw new Error(`Invalid JSON body: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function openUrlInBrowser(url: string): void {
  try {
    if (process.platform === 'win32') {
      const child = spawn('cmd', ['/c', 'start', '', url], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
    } else {
      const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
    }
  } catch {
    // ignore browser-open failures; URL is printed to stdout
  }
}

export function createProfileUiServer(options: ProfileUiServerOptions = {}): http.Server {
  const paths = getPipelinePaths(options.homeDir);
  const profileStore = new ProfileStore(
    paths.profilesFile,
    paths.chromeProfileDir,
    paths.chromeProfilesDir,
    DEFAULT_CDP_PORT,
  );
  const quotaStore = new QuotaStore(paths.quotaStateFile);
  const sessionStore = new SessionStore(paths.sessionsFile);
  const launchChromeFn = options.launchChromeFn ?? launchChrome;
  const checkCdpReadyFn = options.checkCdpReadyFn ?? isCdpEndpointReady;

  return http.createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = parsedUrl.pathname;

    try {
      // GET / -> Dashboard HTML
      if (method === 'GET' && pathname === '/') {
        const html = renderDashboardHtml();
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      // GET /api/profiles
      if (method === 'GET' && pathname === '/api/profiles') {
        const profiles = await profileStore.listProfiles({ includeDisabled: true });
        const summaries = await quotaStore.getProfileSummaries(profiles.map((p) => p.name));
        const runningFlags = await Promise.all(
          profiles.map((p) => checkCdpReadyFn(`http://127.0.0.1:${p.port}`, 350).catch(() => false)),
        );
        const enriched = profiles.map((p, idx) => ({
          ...p,
          quotas: summaries[p.name],
          cdpRunning: runningFlags[idx] ?? false,
        }));
        sendJson(res, 200, { profiles: enriched });
        return;
      }

      // POST /api/profiles
      if (method === 'POST' && pathname === '/api/profiles') {
        const body = await readJsonBody(req);
        const name = typeof body.name === 'string' ? body.name : '';
        const label = typeof body.label === 'string' ? body.label : undefined;
        let port: number | undefined;
        if (body.port !== undefined && body.port !== null && body.port !== '') {
          const parsedPort = Number(body.port);
          if (!Number.isInteger(parsedPort)) {
            sendJson(res, 400, { error: 'Port must be an integer between 1 and 65535.' });
            return;
          }
          port = parsedPort;
        }
        const created = await profileStore.addProfile({ name, label, port });
        sendJson(res, 201, { profile: created });
        return;
      }

      // POST /api/profiles/:name/launch
      const launchMatch = pathname.match(/^\/api\/profiles\/([^/]+)\/launch$/);
      if (method === 'POST' && launchMatch) {
        const name = decodeURIComponent(launchMatch[1]!);
        const profile = await profileStore.getProfile(name);
        if (!profile) {
          sendJson(res, 404, { error: `Profile '${name}' not found.` });
          return;
        }
        const result = await launchChromeFn({
          port: profile.port,
          userDataDir: profile.userDataDir,
        });
        sendJson(res, 200, result);
        return;
      }

      // PATCH or DELETE /api/profiles/:name
      const itemMatch = pathname.match(/^\/api\/profiles\/([^/]+)$/);
      if (itemMatch) {
        const name = decodeURIComponent(itemMatch[1]!);

        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const existing = await profileStore.getProfile(name);
          if (!existing) {
            sendJson(res, 404, { error: `Profile '${name}' not found.` });
            return;
          }

          let effectiveName = existing.name;
          if (typeof body.newName === 'string' && body.newName.trim().length > 0) {
            const targetName = body.newName.trim().toLowerCase();
            if (targetName !== existing.name) {
              const renamed = await profileStore.renameProfile(existing.name, targetName);
              await quotaStore.renameProfile(existing.name, renamed.name);
              await sessionStore.renameProfile(existing.name, renamed.name);
              effectiveName = renamed.name;
            }
          }

          const updates: { label?: string; enabled?: boolean } = {};
          if (typeof body.label === 'string') updates.label = body.label;
          if (typeof body.enabled === 'boolean') updates.enabled = body.enabled;

          const updated =
            updates.label !== undefined || updates.enabled !== undefined
              ? await profileStore.updateProfile(effectiveName, updates)
              : (await profileStore.getProfile(effectiveName))!;

          sendJson(res, 200, { profile: updated });
          return;
        }

        if (method === 'DELETE') {
          const deleted = await profileStore.removeProfile(name);
          sendJson(res, 200, { deleted });
          return;
        }
      }

      sendJson(res, 404, { error: `Not found: ${method} ${pathname}` });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 400, { error: message });
    }
  });
}

export async function startProfileUiServer(
  options: StartProfileUiServerOptions = {},
): Promise<{ server: http.Server; url: string; port: number }> {
  const port = options.port ?? 3847;
  const server = createProfileUiServer(options);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const url = `http://127.0.0.1:${actualPort}`;

  if (options.openBrowser) {
    openUrlInBrowser(url);
  }

  return { server, url, port: actualPort };
}
