import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProfileUiServer } from '../src/ui/server.js';

async function startTestServer(server: http.Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const addr = server.address();
  if (!addr || typeof addr !== 'object') throw new Error('Server failed to bind');
  return `http://127.0.0.1:${addr.port}`;
}

describe('Profile Manager Web UI Server', () => {
  let tmpDir: string;
  let server: http.Server;
  let baseUrl: string;
  let launchChromeFn: ReturnType<typeof vi.fn>;
  let checkCdpReadyFn: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gemini-pipeline-ui-'));
    launchChromeFn = vi.fn(async (opts: { port?: number; userDataDir: string }) => ({
      chromePath: 'chrome',
      port: opts.port ?? 9333,
      endpoint: `http://127.0.0.1:${opts.port ?? 9333}`,
      userDataDir: opts.userDataDir,
      alreadyRunning: false,
      ready: true,
    }));
    checkCdpReadyFn = vi.fn(async () => false);
    server = createProfileUiServer({
      homeDir: tmpDir,
      launchChromeFn,
      checkCdpReadyFn,
    });
    baseUrl = await startTestServer(server);
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('serves the dashboard HTML on GET /', async () => {
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const html = await res.text();
    expect(html).toContain('Gemini Pipeline');
    expect(html).toContain('Add Profile');
  });

  it('lists, adds, renames, updates, launches, and deletes profiles via REST API', async () => {
    // 1. Initial list has default profile
    const list1 = await fetch(`${baseUrl}/api/profiles`);
    expect(list1.status).toBe(200);
    const data1 = (await list1.json()) as {
      profiles: Array<{ name: string; port: number; cdpRunning: boolean }>;
    };
    expect(data1.profiles).toHaveLength(1);
    expect(data1.profiles[0]?.name).toBe('default');
    expect(data1.profiles[0]?.cdpRunning).toBe(false);

    // 2. Add a new profile
    const addRes = await fetch(`${baseUrl}/api/profiles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'work', label: 'Work Account' }),
    });
    expect(addRes.status).toBe(201);
    const added = (await addRes.json()) as { profile: { name: string; port: number; userDataDir: string } };
    expect(added.profile.name).toBe('work');
    expect(added.profile.port).toBe(9334);

    // Duplicate add rejected
    const dupRes = await fetch(`${baseUrl}/api/profiles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'work' }),
    });
    expect(dupRes.status).toBe(400);

    // 3. Rename & update label/enabled
    const renameRes = await fetch(`${baseUrl}/api/profiles/work`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newName: 'office', label: 'Office Account', enabled: false }),
    });
    expect(renameRes.status).toBe(200);
    const renamed = (await renameRes.json()) as {
      profile: { name: string; label?: string; enabled: boolean; userDataDir: string };
    };
    expect(renamed.profile.name).toBe('office');
    expect(renamed.profile.label).toBe('Office Account');
    expect(renamed.profile.enabled).toBe(false);
    expect(renamed.profile.userDataDir).toBe(added.profile.userDataDir);

    // Cannot rename default
    const renameDefault = await fetch(`${baseUrl}/api/profiles/default`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newName: 'primary' }),
    });
    expect(renameDefault.status).toBe(400);

    // 4. Launch Chrome for renamed profile
    const launchRes = await fetch(`${baseUrl}/api/profiles/office/launch`, {
      method: 'POST',
    });
    expect(launchRes.status).toBe(200);
    expect(launchChromeFn).toHaveBeenCalledWith({
      port: 9334,
      userDataDir: added.profile.userDataDir,
    });

    // 5. Delete renamed profile
    const delRes = await fetch(`${baseUrl}/api/profiles/office`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);

    // Cannot delete default
    const delDefault = await fetch(`${baseUrl}/api/profiles/default`, { method: 'DELETE' });
    expect(delDefault.status).toBe(400);

    // Final list back to default only
    const list2 = await fetch(`${baseUrl}/api/profiles`);
    const data2 = (await list2.json()) as { profiles: Array<{ name: string }> };
    expect(data2.profiles.map((p) => p.name)).toEqual(['default']);
  });
});
