import { describe, expect, it, vi } from 'vitest';
import { AutoUpdater } from '../src/updater/auto-updater.js';

describe('AutoUpdater', () => {
  it('pulls, runs npm install when package.json changed, rebuilds, and emits RESTART_REQUIRED alert', async () => {
    const calls: string[] = [];
    const runCmdFn = vi.fn(async (cmd: string, args: string[]) => {
      calls.push(`${cmd} ${args.join(' ')}`);
      if (args[0] === 'rev-parse' && args[2] === 'HEAD') return { stdout: 'abc1234\n', stderr: '' };
      if (args[0] === 'rev-parse' && args[2] === '@{u}') return { stdout: 'def5678\n', stderr: '' };
      if (args[0] === 'status') return { stdout: '', stderr: '' };
      if (args[0] === 'diff') return { stdout: 'src/index.ts\npackage.json\n', stderr: '' };
      return { stdout: '', stderr: '' };
    });

    const updater = new AutoUpdater({
      repoDir: '/fake/repo',
      runCmdFn,
      hasGitDirFn: () => true,
    });

    const status = await updater.checkAndUpdate({ force: true });
    expect(status.autoUpdated).toBe(true);
    expect(status.restartRequired).toBe(true);
    expect(status.updatedFrom).toBe('abc1234');
    expect(status.updatedTo).toBe('def5678');
    expect(calls).toEqual([
      'git fetch --quiet',
      'git rev-parse --short HEAD',
      'git rev-parse --short @{u}',
      'git status --porcelain',
      'git diff --name-only HEAD..@{u}',
      'git pull --ff-only',
      'npm install',
      'npm run build',
    ]);

    const alerts = updater.getAlerts();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.code).toBe('RESTART_REQUIRED');
    expect(alerts[0]?.message).toMatch(/close and reopen Antigravity/i);
  });

  it('skips npm install when package files did not change', async () => {
    const calls: string[] = [];
    const runCmdFn = vi.fn(async (cmd: string, args: string[]) => {
      calls.push(`${cmd} ${args.join(' ')}`);
      if (args[0] === 'rev-parse' && args[2] === 'HEAD') return { stdout: 'aaa1111\n', stderr: '' };
      if (args[0] === 'rev-parse' && args[2] === '@{u}') return { stdout: 'bbb2222\n', stderr: '' };
      if (args[0] === 'status') return { stdout: '', stderr: '' };
      if (args[0] === 'diff') return { stdout: 'src/providers/base-provider.ts\n', stderr: '' };
      return { stdout: '', stderr: '' };
    });

    const updater = new AutoUpdater({
      repoDir: '/fake/repo',
      runCmdFn,
      hasGitDirFn: () => true,
    });

    const status = await updater.checkAndUpdate({ force: true });
    expect(status.autoUpdated).toBe(true);
    expect(calls).not.toContain('npm install');
    expect(calls).toContain('npm run build');
  });

  it('skips pull and emits UPDATE_DIRTY_TREE when local working tree is dirty', async () => {
    const calls: string[] = [];
    const runCmdFn = vi.fn(async (cmd: string, args: string[]) => {
      calls.push(`${cmd} ${args.join(' ')}`);
      if (args[0] === 'rev-parse' && args[2] === 'HEAD') return { stdout: 'aaa1111\n', stderr: '' };
      if (args[0] === 'rev-parse' && args[2] === '@{u}') return { stdout: 'bbb2222\n', stderr: '' };
      if (args[0] === 'status') return { stdout: ' M src/index.ts\n', stderr: '' };
      return { stdout: '', stderr: '' };
    });

    const updater = new AutoUpdater({
      repoDir: '/fake/repo',
      runCmdFn,
      hasGitDirFn: () => true,
    });

    const status = await updater.checkAndUpdate({ force: true });
    expect(status.autoUpdated).toBe(false);
    expect(status.updateAvailable).toBe(true);
    expect(status.dirtyWorkingTree).toBe(true);
    expect(calls).not.toContain('git pull --ff-only');

    const alerts = updater.getAlerts();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.code).toBe('UPDATE_DIRTY_TREE');
  });

  it('does nothing when already up to date', async () => {
    const calls: string[] = [];
    const runCmdFn = vi.fn(async (cmd: string, args: string[]) => {
      calls.push(`${cmd} ${args.join(' ')}`);
      if (args[0] === 'rev-parse') return { stdout: 'same123\n', stderr: '' };
      return { stdout: '', stderr: '' };
    });

    const updater = new AutoUpdater({
      repoDir: '/fake/repo',
      runCmdFn,
      hasGitDirFn: () => true,
    });

    const status = await updater.checkAndUpdate({ force: true });
    expect(status.updateAvailable).toBe(false);
    expect(status.autoUpdated).toBe(false);
    expect(status.restartRequired).toBe(false);
    expect(updater.getAlerts()).toEqual([]);
  });
});
