import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { McpAlert, UpdateStatus } from '../types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_CHECK_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes

export type RunCommandFn = (
  cmd: string,
  args: string[],
  cwd: string,
) => Promise<{ stdout: string; stderr: string }>;

export interface AutoUpdaterOptions {
  repoDir?: string;
  checkIntervalMs?: number;
  runCmdFn?: RunCommandFn;
  hasGitDirFn?: (repoDir: string) => boolean;
}

function defaultRepoDir(): string {
  // Works from both dist/updater/auto-updater.js and src/updater/auto-updater.ts
  return path.resolve(__dirname, '..', '..');
}

function defaultRunCommand(
  cmd: string,
  args: string[],
  cwd: string,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const isWinNpm = process.platform === 'win32' && cmd === 'npm';
    const executable = isWinNpm ? 'npm.cmd' : cmd;
    execFile(
      executable,
      args,
      { cwd, timeout: 120_000, windowsHide: true, maxBuffer: 5 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const detail = stderr?.trim() || stdout?.trim() || err.message;
          reject(new Error(`${cmd} ${args.join(' ')} failed: ${detail}`));
          return;
        }
        resolve({ stdout: stdout ?? '', stderr: stderr ?? '' });
      },
    );
  });
}

export class AutoUpdater {
  public readonly repoDir: string;
  private readonly checkIntervalMs: number;
  private readonly runCmd: RunCommandFn;
  private readonly hasGitDir: (repoDir: string) => boolean;
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<UpdateStatus> | null = null;
  private lastCheckMs = 0;
  private status: UpdateStatus;

  constructor(options: AutoUpdaterOptions = {}) {
    this.repoDir = options.repoDir ?? defaultRepoDir();
    this.checkIntervalMs = options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS;
    this.runCmd = options.runCmdFn ?? defaultRunCommand;
    this.hasGitDir =
      options.hasGitDirFn ?? ((dir) => fs.existsSync(path.join(dir, '.git')));

    this.status = {
      repoDir: this.repoDir,
      isGitRepo: this.hasGitDir(this.repoDir),
      updateAvailable: false,
      autoUpdated: false,
      restartRequired: false,
    };
  }

  getStatus(): UpdateStatus {
    return { ...this.status };
  }

  getAlerts(): McpAlert[] {
    const alerts: McpAlert[] = [];

    if (this.status.restartRequired) {
      alerts.push({
        severity: 'update',
        code: 'RESTART_REQUIRED',
        message: `gemini-pipeline automatically pulled an update from GitHub (${this.status.updatedFrom ?? '?'} -> ${this.status.updatedTo ?? '?'}) and rebuilt dist/. Please close and reopen Antigravity to load the new version.`,
        suggestedAction: 'Close and reopen Antigravity (or reload MCP servers).',
        repoDir: this.repoDir,
      });
    } else if (this.status.updateAvailable && this.status.dirtyWorkingTree) {
      alerts.push({
        severity: 'update',
        code: 'UPDATE_DIRTY_TREE',
        message: `A newer version of gemini-pipeline is available on GitHub (${this.status.currentCommit ?? '?'} -> ${this.status.remoteCommit ?? '?'}), but auto-pull was skipped because the local working tree has uncommitted changes.`,
        suggestedAction: `Commit or stash local changes in ${this.repoDir}, then run \`gemini-pipeline update\`.`,
        repoDir: this.repoDir,
      });
    }

    return alerts;
  }

  async checkAndUpdate(options?: { force?: boolean }): Promise<UpdateStatus> {
    if (process.env.GEMINI_PIPELINE_AUTO_UPDATE === 'false' && !options?.force) {
      return this.getStatus();
    }

    // Already updated in this process lifetime — wait for restart instead of pulling repeatedly
    if (this.status.restartRequired && !options?.force) {
      return this.getStatus();
    }

    if (this.inFlight) {
      return this.inFlight;
    }

    const now = Date.now();
    if (!options?.force && this.lastCheckMs > 0 && now - this.lastCheckMs < this.checkIntervalMs) {
      return this.getStatus();
    }

    this.inFlight = this.runCheckAndUpdate().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async runCheckAndUpdate(): Promise<UpdateStatus> {
    this.lastCheckMs = Date.now();
    const lastCheckedAt = new Date().toISOString();
    const isGitRepo = this.hasGitDir(this.repoDir);

    if (!isGitRepo) {
      this.status = {
        ...this.status,
        isGitRepo: false,
        updateAvailable: false,
        lastCheckedAt,
      };
      return this.getStatus();
    }

    try {
      await this.runCmd('git', ['fetch', '--quiet'], this.repoDir);

      const { stdout: headOut } = await this.runCmd(
        'git',
        ['rev-parse', '--short', 'HEAD'],
        this.repoDir,
      );
      const { stdout: remoteOut } = await this.runCmd(
        'git',
        ['rev-parse', '--short', '@{u}'],
        this.repoDir,
      );

      const currentCommit = headOut.trim();
      const remoteCommit = remoteOut.trim();

      if (!remoteCommit || currentCommit === remoteCommit) {
        this.status = {
          ...this.status,
          isGitRepo: true,
          currentCommit,
          remoteCommit,
          updateAvailable: false,
          dirtyWorkingTree: false,
          lastCheckedAt,
          error: undefined,
        };
        return this.getStatus();
      }

      // Remote has new commits — check working tree cleanliness before pulling
      const { stdout: statusOut } = await this.runCmd(
        'git',
        ['status', '--porcelain'],
        this.repoDir,
      );
      if (statusOut.trim().length > 0) {
        this.status = {
          ...this.status,
          isGitRepo: true,
          currentCommit,
          remoteCommit,
          updateAvailable: true,
          dirtyWorkingTree: true,
          lastCheckedAt,
          error: undefined,
        };
        return this.getStatus();
      }

      // Check whether dependencies changed so we only run `npm install` when needed
      const { stdout: diffOut } = await this.runCmd(
        'git',
        ['diff', '--name-only', 'HEAD..@{u}'],
        this.repoDir,
      );
      const changedFiles = diffOut
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const depsChanged = changedFiles.some(
        (f) => f === 'package.json' || f === 'package-lock.json',
      );

      await this.runCmd('git', ['pull', '--ff-only'], this.repoDir);

      if (depsChanged) {
        await this.runCmd('npm', ['install'], this.repoDir);
      }

      await this.runCmd('npm', ['run', 'build'], this.repoDir);

      this.status = {
        repoDir: this.repoDir,
        isGitRepo: true,
        currentCommit: remoteCommit,
        remoteCommit,
        updateAvailable: false,
        autoUpdated: true,
        restartRequired: true,
        updatedFrom: currentCommit,
        updatedTo: remoteCommit,
        dirtyWorkingTree: false,
        lastCheckedAt,
        error: undefined,
      };
      return this.getStatus();
    } catch (err) {
      this.status = {
        ...this.status,
        isGitRepo: true,
        lastCheckedAt,
        error: err instanceof Error ? err.message : String(err),
      };
      return this.getStatus();
    }
  }

  startBackgroundCheck(): void {
    if (this.timer || process.env.GEMINI_PIPELINE_AUTO_UPDATE === 'false') {
      return;
    }
    // Non-blocking initial check (0 ms added to MCP startup or tool calls)
    void this.checkAndUpdate().catch(() => {});
    this.timer = setInterval(() => {
      void this.checkAndUpdate().catch(() => {});
    }, this.checkIntervalMs);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
