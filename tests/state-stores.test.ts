import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readJsonFile, writeJsonFile } from '../src/state/json-store.js';
import { ProfileStore } from '../src/state/profile-store.js';
import { QuotaStore } from '../src/state/quota-store.js';
import { SelectorStore } from '../src/state/selector-store.js';
import { SessionStore } from '../src/state/session-store.js';

describe('State Stores', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gemini-pipeline-state-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  describe('json-store', () => {
    it('returns default value when file is missing, empty, or corrupted', async () => {
      const missingPath = path.join(tmpDir, 'missing.json');
      expect(await readJsonFile(missingPath, () => ({ ok: true }))).toEqual({ ok: true });

      const emptyPath = path.join(tmpDir, 'empty.json');
      await fs.writeFile(emptyPath, '   ', 'utf-8');
      expect(await readJsonFile(emptyPath, () => ({ ok: true }))).toEqual({ ok: true });

      const corruptPath = path.join(tmpDir, 'corrupt.json');
      await fs.writeFile(corruptPath, '{not valid json', 'utf-8');
      expect(await readJsonFile(corruptPath, () => ({ fallback: 42 }))).toEqual({ fallback: 42 });
    });

    it('writes JSON atomically and creates parent directories', async () => {
      const nested = path.join(tmpDir, 'a', 'b', 'data.json');
      await writeJsonFile(nested, { hello: 'world', count: 3 });
      const loaded = await readJsonFile(nested, () => ({}));
      expect(loaded).toEqual({ hello: 'world', count: 3 });
    });
  });

  describe('SessionStore', () => {
    it('creates, touches, lists, filters, and closes sessions', async () => {
      const store = new SessionStore(path.join(tmpDir, 'sessions.json'));

      const s1 = await store.createSession({
        provider: 'gemini',
        url: 'https://gemini.google.com/app/abc',
        model: '2.5 Pro',
        label: 'Architecture review',
      });
      expect(s1.id).toMatch(/^gemini-/);
      expect(s1.messageCount).toBe(1);
      expect(s1.closed).toBe(false);

      const s2 = await store.createSession({
        provider: 'aistudio',
        url: 'https://aistudio.google.com/prompts/123',
        model: '2.5 Flash',
      });

      const touched = await store.touchSession(s1.id, {
        url: 'https://gemini.google.com/app/abc-updated',
      });
      expect(touched?.messageCount).toBe(2);
      expect(touched?.url).toBe('https://gemini.google.com/app/abc-updated');

      const active = await store.listSessions();
      expect(active).toHaveLength(2);

      const onlyGemini = await store.listSessions({ provider: 'gemini' });
      expect(onlyGemini).toHaveLength(1);
      expect(onlyGemini[0]?.id).toBe(s1.id);

      await store.closeSession(s2.id);
      expect(await store.listSessions()).toHaveLength(1);
      expect(await store.listSessions({ includeClosed: true })).toHaveLength(2);
    });

    it('preserves all sessions under concurrent createSession calls (lockfile safety)', async () => {
      const store = new SessionStore(path.join(tmpDir, 'sessions-concurrent.json'));
      const created = await Promise.all(
        Array.from({ length: 10 }, (_, idx) =>
          store.createSession({
            provider: idx % 2 === 0 ? 'gemini' : 'aistudio',
            url: `https://gemini.google.com/app/thread-${idx}`,
            label: `Thread ${idx}`,
          }),
        ),
      );
      expect(created).toHaveLength(10);
      const listed = await store.listSessions();
      expect(listed).toHaveLength(10);
    });
  });

  describe('SelectorStore', () => {
    it('loads defaults, prepends self-healed selectors, merges/replaces, and resets', async () => {
      const store = new SelectorStore(path.join(tmpDir, 'selectors.json'));

      const initial = await store.getSelectors('gemini');
      expect(initial.promptInput.length).toBeGreaterThan(0);

      const healed = await store.prependSelector('gemini', 'promptInput', 'div.new-prompt-box');
      expect(healed.source).toBe('self-healed');
      expect(healed.selectors.promptInput[0]).toBe('div.new-prompt-box');

      // Deduplicates when prepending the same selector again
      await store.prependSelector('gemini', 'promptInput', 'div.new-prompt-box');
      const afterDup = await store.getSelectors('gemini');
      expect(afterDup.promptInput.filter((s) => s === 'div.new-prompt-box')).toHaveLength(1);

      // Replace mode
      const replaced = await store.updateSelectors(
        'aistudio',
        { sendButton: ['button.custom-run'] },
        { merge: false, source: 'manual' },
      );
      expect(replaced.selectors.sendButton).toEqual(['button.custom-run']);
      expect(replaced.source).toBe('manual');

      // Reset restores defaults
      const reset = await store.resetProvider('aistudio');
      expect(reset.source).toBe('default');
      expect(reset.selectors.sendButton.length).toBeGreaterThan(1);
    });

    it('rejects unknown selector role keys and deduplicates merged updates', async () => {
      const store = new SelectorStore(path.join(tmpDir, 'selectors-validation.json'));

      await expect(
        store.updateSelectors('gemini', {
          // @ts-expect-error testing runtime rejection of invalid role key
          prompt_input: ['textarea'],
        }),
      ).rejects.toThrow(/Unknown selector role/i);

      const merged = await store.updateSelectors(
        'gemini',
        { sendButton: ['button.a', 'button.a', 'button.b'] },
        { merge: true },
      );
      expect(merged.selectors.sendButton.slice(0, 2)).toEqual(['button.a', 'button.b']);
      expect(merged.selectors.sendButton.filter((s) => s === 'button.a')).toHaveLength(1);
    });

    it('backfills chatModeButton and taskModeButton when loading an older selectors.json', async () => {
      const legacyFile = path.join(tmpDir, 'selectors-legacy.json');
      await fs.writeFile(
        legacyFile,
        JSON.stringify({
          version: 1,
          updatedAt: '2026-01-01T00:00:00.000Z',
          providers: {
            gemini: {
              selectors: {
                promptInput: ['div.custom-input'],
                sendButton: ['button.custom-send'],
                stopButton: ['button.stop'],
                responseContainer: ['model-response'],
                modelSelector: ['button.model'],
                modelOption: ['button[role="menuitem"]'],
                newChatButton: ['a[href="/app"]'],
                quotaBanner: ['[role="alert"]'],
                fileUploadInput: ['input[type="file"]'],
              },
              updatedAt: '2026-01-01T00:00:00.000Z',
              source: 'manual',
            },
            aistudio: {
              selectors: {
                promptInput: ['textarea'],
              },
              updatedAt: '2026-01-01T00:00:00.000Z',
              source: 'default',
            },
          },
        }),
        'utf-8',
      );

      const store = new SelectorStore(legacyFile);
      const gemini = await store.getSelectors('gemini');
      expect(gemini.promptInput).toEqual(['div.custom-input']);
      expect(gemini.chatModeButton.length).toBeGreaterThan(0);
      expect(gemini.taskModeButton.length).toBeGreaterThan(0);

      const aistudio = await store.getSelectors('aistudio');
      expect(Array.isArray(aistudio.chatModeButton)).toBe(true);
      expect(Array.isArray(aistudio.taskModeButton)).toBe(true);
    });
  });

  describe('QuotaStore', () => {
    it('tracks quota exhaustion, cooldown expiration, failovers, and recovery', async () => {
      const store = new QuotaStore(path.join(tmpDir, 'quota-state.json'), 60_000);
      const t0 = 1_700_000_000_000;

      expect(await store.isProviderAvailable('gemini', t0)).toBe(true);

      await store.recordQuotaExhausted('gemini', 'Rate limit reached', 60_000, t0);
      expect(await store.isProviderAvailable('gemini', t0 + 30_000)).toBe(false);
      // Cooldown expires after 60s
      expect(await store.isProviderAvailable('gemini', t0 + 60_001)).toBe(true);

      await store.recordFailover('gemini');
      const summary = await store.getSummary(t0 + 10_000);
      expect(summary.gemini.inCooldown).toBe(true);
      expect(summary.gemini.totalFailovers).toBe(1);
      expect(summary.aistudio.inCooldown).toBe(false);

      await store.recordSuccess('gemini');
      const recovered = await store.getSummary(t0 + 10_000);
      expect(recovered.gemini.status).toBe('available');
      expect(recovered.gemini.inCooldown).toBe(false);
    });

    it('preserves all request counts under concurrent recordSuccess calls', async () => {
      const store = new QuotaStore(path.join(tmpDir, 'quota-concurrent.json'), 60_000);
      await Promise.all(Array.from({ length: 8 }, () => store.recordSuccess('gemini')));
      const summary = await store.getSummary();
      expect(summary.gemini.totalRequests).toBe(8);
    });

    it('isolates quota cooldown state per Chrome profile', async () => {
      const store = new QuotaStore(path.join(tmpDir, 'quota-profiles.json'), 60_000);
      const t0 = 1_700_000_000_000;

      await store.recordQuotaExhausted('gemini', 'Limit reached', 60_000, t0, 'default');
      expect(await store.isProviderAvailable('gemini', t0 + 10_000, 'default')).toBe(false);
      expect(await store.isProviderAvailable('gemini', t0 + 10_000, 'work')).toBe(true);

      await store.recordSuccess('gemini', 'work');
      const summaries = await store.getProfileSummaries(['default', 'work'], t0 + 10_000);
      expect(summaries.default!.gemini.inCooldown).toBe(true);
      expect(summaries.work!.gemini.inCooldown).toBe(false);
      expect(summaries.work!.gemini.totalRequests).toBe(1);
    });
  });

  describe('ProfileStore', () => {
    it('creates default profile, adds new profiles with auto-assigned ports, and guards removal', async () => {
      const store = new ProfileStore(
        path.join(tmpDir, 'profiles.json'),
        path.join(tmpDir, 'chrome-profile'),
        path.join(tmpDir, 'chrome-profiles'),
        9333,
      );

      const initial = await store.listProfiles();
      expect(initial).toHaveLength(1);
      expect(initial[0]?.name).toBe('default');
      expect(initial[0]?.port).toBe(9333);

      const work = await store.addProfile({ name: 'Work', label: 'Work Account' });
      expect(work.name).toBe('work');
      expect(work.port).toBe(9334);
      expect(work.userDataDir).toContain(path.join('chrome-profiles', 'work'));

      const alt = await store.addProfile({ name: 'alt2' });
      expect(alt.port).toBe(9335);

      await expect(store.addProfile({ name: 'work' })).rejects.toThrow(/already exists/i);
      await expect(store.addProfile({ name: 'dup-port', port: 9334 })).rejects.toThrow(
        /already assigned/i,
      );
      await expect(store.removeProfile('default')).rejects.toThrow(/cannot remove/i);

      await store.removeProfile('alt2');
      const remaining = await store.listProfiles();
      expect(remaining.map((p) => p.name)).toEqual(['default', 'work']);

      const renamed = await store.renameProfile('work', 'office');
      expect(renamed.name).toBe('office');
      expect(renamed.userDataDir).toBe(work.userDataDir);
      await expect(store.renameProfile('default', 'main')).rejects.toThrow(/cannot rename/i);
    });

    it('renames profile references inside QuotaStore and SessionStore', async () => {
      const quotaStore = new QuotaStore(path.join(tmpDir, 'quota-rename.json'), 60_000);
      await quotaStore.recordSuccess('gemini', 'work');
      await quotaStore.renameProfile('work', 'office');
      const summaries = await quotaStore.getProfileSummaries(['office']);
      expect(summaries.office!.gemini.totalRequests).toBe(1);

      const sessionStore = new SessionStore(path.join(tmpDir, 'sessions-rename.json'));
      await sessionStore.createSession({
        profile: 'work',
        provider: 'gemini',
        url: 'https://gemini.google.com/app/r1',
      });
      await sessionStore.renameProfile('work', 'office');
      const officeSessions = await sessionStore.listSessions({ profile: 'office' });
      expect(officeSessions).toHaveLength(1);
      expect(await sessionStore.listSessions({ profile: 'work' })).toHaveLength(0);
    });
  });
});
