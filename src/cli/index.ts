#!/usr/bin/env node
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { launchChrome } from '../browser/chrome-launcher.js';
import { DEFAULT_CDP_PORT, getDefaultCdpEndpoint, getPipelinePaths } from '../config/paths.js';
import { startMcpServer } from '../mcp/start-server.js';
import { PipelineOrchestrator } from '../orchestrator/orchestrator.js';
import { ProfileStore } from '../state/profile-store.js';
import { QuotaStore } from '../state/quota-store.js';
import { SessionStore } from '../state/session-store.js';
import { startProfileUiServer } from '../ui/server.js';
import type { ProviderName } from '../types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const RULE_START_MARKER = '<!-- gemini-pipeline:start -->';
export const RULE_END_MARKER = '<!-- gemini-pipeline:end -->';

function getBundledSkillPath(): string {
  // Works from both dist/cli/index.js and src/cli/index.ts
  return path.resolve(__dirname, '..', '..', 'skills', 'gemini-pipeline', 'SKILL.md');
}

function getBundledAvoidGpSkillPath(): string {
  return path.resolve(__dirname, '..', '..', 'skills', 'avoidgp', 'SKILL.md');
}

function getBundledConsiderGpSkillPath(): string {
  return path.resolve(__dirname, '..', '..', 'skills', 'considergp', 'SKILL.md');
}

function getBundledRulePath(): string {
  return path.resolve(__dirname, '..', '..', 'rules', 'gemini-pipeline', 'GEMINI.md');
}

/**
 * Idempotently inserts or replaces the gemini-pipeline marked block inside a GEMINI.md file,
 * preserving all surrounding user content.
 */
export function upsertMarkedBlock(
  existingContent: string,
  markedBlock: string,
  startMarker: string = RULE_START_MARKER,
  endMarker: string = RULE_END_MARKER,
): string {
  const block = markedBlock.trim();
  const startIdx = existingContent.indexOf(startMarker);
  const endIdx = existingContent.indexOf(endMarker);

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = existingContent.slice(0, startIdx).replace(/\s+$/, '');
    const after = existingContent.slice(endIdx + endMarker.length).trim();
    const parts = [before, block, after].filter((p) => p.length > 0);
    return `${parts.join('\n\n')}\n`;
  }

  const trimmedExisting = existingContent.trim();
  if (!trimmedExisting) {
    return `${block}\n`;
  }
  return `${trimmedExisting}\n\n${block}\n`;
}

export function createCli(): Command {
  const program = new Command();

  program
    .name('gemini-pipeline')
    .description(
      'Orchestrate and offload tasks to Gemini Web and Google AI Studio via Chrome DevTools Protocol (CDP) and MCP.',
    )
    .version('0.1.0');

  // 1. launch-chrome
  program
    .command('launch-chrome')
    .description(
      'Launch Google Chrome with remote debugging enabled and a dedicated persistent profile.',
    )
    .option('-p, --port <port>', 'Remote debugging port (overrides profile port)')
    .option('--profile <name>', 'Configured profile name from profiles.json', 'default')
    .option('--profile-dir <dir>', 'Persistent Chrome user-data-dir (overrides profile dir)')
    .option('--chrome-path <path>', 'Explicit path to Chrome/Chromium executable')
    .option('--no-open-tabs', 'Do not automatically open Gemini and AI Studio tabs')
    .action(async (opts) => {
      const paths = getPipelinePaths();
      const profileStore = new ProfileStore(
        paths.profilesFile,
        paths.chromeProfileDir,
        paths.chromeProfilesDir,
        DEFAULT_CDP_PORT,
      );
      const profile = await profileStore.getProfile(opts.profile);
      if (!profile && !opts.port && !opts.profileDir && opts.profile !== 'default') {
        console.error(
          `Profile '${opts.profile}' not found. Run 'gemini-pipeline profile add ${opts.profile}' first.`,
        );
        process.exit(1);
      }

      const rawPort = opts.port ?? String(profile?.port ?? DEFAULT_CDP_PORT);
      const port = Number.parseInt(rawPort, 10);
      if (Number.isNaN(port) || port < 1 || port > 65535) {
        console.error(`Invalid port: ${rawPort}`);
        process.exit(1);
      }

      try {
        const result = await launchChrome({
          port,
          userDataDir: opts.profileDir ?? profile?.userDataDir ?? paths.chromeProfileDir,
          chromePath: opts.chromePath,
          openUrls: opts.openTabs === false ? [] : undefined,
        });

        if (result.alreadyRunning) {
          console.log(`Chrome CDP is already reachable at ${result.endpoint}`);
        } else {
          console.log(`Launched Chrome (${result.chromePath})`);
          console.log(`  CDP Endpoint: ${result.endpoint}`);
          console.log(`  Profile Dir:  ${result.userDataDir}`);
          console.log(`  CDP Ready:    ${result.ready ? 'yes' : 'not yet (still starting)'}`);
          console.log(
            '\nSign in to https://gemini.google.com/app and https://aistudio.google.com/prompts/new_chat in this Chrome window once; your session will persist.',
          );
        }
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    });

  // 2. doctor
  program
    .command('doctor')
    .description('Verify Node version, Chrome CDP connectivity, tabs, quotas, and state directory.')
    .option('--cdp-url <url>', 'Chrome CDP endpoint URL', getDefaultCdpEndpoint())
    .option('--json', 'Output machine-readable JSON', false)
    .action(async (opts) => {
      const orchestrator = new PipelineOrchestrator({ cdpEndpoint: opts.cdpUrl });
      try {
        const status = await orchestrator.getStatus();
        const nodeVersion = process.version;
        const major = Number.parseInt(nodeVersion.replace(/^v/, '').split('.')[0] ?? '0', 10);
        const nodeOk = major >= 20;

        if (opts.json) {
          console.log(JSON.stringify({ nodeVersion, nodeOk, ...status }, null, 2));
        } else {
          console.log('gemini-pipeline doctor\n');
          console.log(`Node.js:      ${nodeVersion} ${nodeOk ? '[OK]' : '[WARN: >=20 recommended]'}`);
          console.log(`State Dir:    ${status.stateDir}`);
          console.log(
            `Chrome CDP:   ${status.cdpEndpoint} ${status.cdpConnected ? '[CONNECTED]' : '[NOT CONNECTED]'}`,
          );
          if (!status.cdpConnected) {
            console.log(`  Error: ${status.cdpError}`);
            console.log(
              '  Hint:  The MCP server auto-launches Chrome on demand. Run `gemini-pipeline launch-chrome` once per device to sign in.',
            );
          } else {
            const geminiTabs = status.tabs.filter((t) => t.provider === 'gemini').length;
            const aistudioTabs = status.tabs.filter((t) => t.provider === 'aistudio').length;
            console.log(
              `Open Tabs:    ${status.tabs.length} total (gemini: ${geminiTabs}, aistudio: ${aistudioTabs})`,
            );
          }

          console.log('\nQuota Status:');
          for (const provider of ['gemini', 'aistudio'] as const) {
            const q = status.quotas[provider];
            const label = q.inCooldown
              ? `EXHAUSTED (cooldown until ${q.cooldownUntil})`
              : 'AVAILABLE';
            console.log(
              `  ${provider.padEnd(10)} ${label} | requests=${q.totalRequests}, failovers=${q.totalFailovers}`,
            );
          }

          console.log(
            `\nSessions:     ${status.sessions.active} active / ${status.sessions.total} total`,
          );
          if (status.profiles && status.profiles.length > 0) {
            console.log('\nProfiles:');
            for (const p of status.profiles) {
              const g = p.quotas.gemini.inCooldown ? 'EXHAUSTED' : 'OK';
              const a = p.quotas.aistudio.inCooldown ? 'EXHAUSTED' : 'OK';
              const state = p.enabled ? 'enabled' : 'disabled';
              console.log(
                `  ${p.name.padEnd(12)} port=${p.port} (${state}) | gemini=${g}, aistudio=${a}`,
              );
            }
          }
          console.log(
            `Selectors:    gemini (${status.selectors.gemini.source}), aistudio (${status.selectors.aistudio.source})`,
          );
          if (status.updateStatus?.restartRequired) {
            console.log(
              `\n[UPDATE] Pulled ${status.updateStatus.updatedFrom} -> ${status.updateStatus.updatedTo}. Close and reopen Antigravity to load it.`,
            );
          } else if (status.updateStatus?.updateAvailable && status.updateStatus.dirtyWorkingTree) {
            console.log(
              `\n[UPDATE] Newer version available on GitHub (${status.updateStatus.currentCommit} -> ${status.updateStatus.remoteCommit}), but working tree has uncommitted changes.`,
            );
          }
        }

        await orchestrator.cdp.disconnect();
        if (!status.cdpConnected || !nodeOk) {
          process.exitCode = 1;
        }
      } catch (err) {
        await orchestrator.cdp.disconnect().catch(() => {});
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    });

  // 3. inspect
  program
    .command('inspect')
    .description('Inspect live DOM selectors on gemini.google.com and/or aistudio.google.com.')
    .argument('[provider]', "Target provider: 'gemini', 'aistudio', or 'all'", 'all')
    .option('--cdp-url <url>', 'Chrome CDP endpoint URL', getDefaultCdpEndpoint())
    .option('--profile <name>', 'Configured profile name to inspect')
    .option('--auto-apply', 'Automatically merge heuristic suggested selector updates', false)
    .option('--json', 'Output full JSON report', false)
    .action(async (providerArg: string, opts) => {
      const targets: ProviderName[] =
        providerArg === 'all'
          ? ['gemini', 'aistudio']
          : providerArg === 'gemini' || providerArg === 'aistudio'
            ? [providerArg]
            : (() => {
                console.error(`Invalid provider '${providerArg}'. Use 'gemini', 'aistudio', or 'all'.`);
                process.exit(1);
              })();

      const orchestrator = new PipelineOrchestrator({ cdpEndpoint: opts.cdpUrl });
      const reports = [];

      try {
        for (const target of targets) {
          const report = await orchestrator.inspectDom(target, {
            autoApply: opts.autoApply,
            profile: opts.profile,
          });
          reports.push(report);

          if (!opts.json) {
            console.log(`\n=== DOM Inspection: ${target} (${report.url}) ===`);
            for (const item of report.selectorHealth) {
              const badge = item.status === 'ok' ? '[OK]     ' : '[MISSING]';
              const detail = item.matchedSelector
                ? `${item.matchedSelector} (${item.matchCount} match)`
                : 'no configured selector matched';
              console.log(`  ${badge} ${item.role.padEnd(20)} ${detail}`);
            }
            const suggestions = Object.entries(report.suggestedUpdates);
            if (suggestions.length > 0) {
              console.log('  Suggested updates:');
              for (const [role, sels] of suggestions) {
                console.log(`    - ${role}: ${(sels ?? []).join(', ')}`);
              }
              if (opts.autoApply) {
                console.log('  -> Applied suggested updates to selectors.json');
              }
            }
          }
        }

        if (opts.json) {
          console.log(JSON.stringify(reports.length === 1 ? reports[0] : reports, null, 2));
        }
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      } finally {
        await orchestrator.cdp.disconnect().catch(() => {});
      }
    });

  // 4. init
  program
    .command('init')
    .description(
      'Initialize ~/.gemini-pipeline state, install the companion Antigravity Skill, and print MCP config.',
    )
    .option(
      '--skill-dir <dir>',
      'Directory where SKILL.md should be installed',
      path.join(os.homedir(), '.gemini', 'config', 'skills', 'gemini-pipeline'),
    )
    .option(
      '--rule-file <path>',
      'Path to the global GEMINI.md always-on rule file',
      path.join(os.homedir(), '.gemini', 'config', 'GEMINI.md'),
    )
    .option('--no-rule', 'Skip installing the always-on global GEMINI.md rule block')
    .option('--cdp-port <port>', 'Chrome CDP port for MCP config snippet', String(DEFAULT_CDP_PORT))
    .option('--dry-run', 'Show actions without writing files', false)
    .action(async (opts) => {
      const cdpPort = Number.parseInt(opts.cdpPort, 10);
      if (Number.isNaN(cdpPort) || cdpPort < 1 || cdpPort > 65535) {
        console.error(`Invalid CDP port: ${opts.cdpPort}`);
        process.exit(1);
      }

      const paths = getPipelinePaths();
      const targetSkillFile = path.join(opts.skillDir, 'SKILL.md');
      const bundledSkillFile = getBundledSkillPath();
      const targetAvoidGpDir = path.join(path.dirname(opts.skillDir), 'avoidgp');
      const targetAvoidGpFile = path.join(targetAvoidGpDir, 'SKILL.md');
      const bundledAvoidGpFile = getBundledAvoidGpSkillPath();
      const targetConsiderGpDir = path.join(path.dirname(opts.skillDir), 'considergp');
      const targetConsiderGpFile = path.join(targetConsiderGpDir, 'SKILL.md');
      const bundledConsiderGpFile = getBundledConsiderGpSkillPath();
      const bundledRuleFile = getBundledRulePath();
      const installRule = opts.rule !== false;

      const mcpConfigSnippet = {
        mcpServers: {
          'gemini-pipeline': {
            command: 'gemini-pipeline',
            args: ['serve'],
            env: {
              GEMINI_PIPELINE_CDP_PORT: String(cdpPort),
            },
          },
        },
      };

      if (opts.dryRun) {
        console.log('[dry-run] Would initialize state directory:', paths.homeDir);
        console.log('[dry-run] Would copy skill from:', bundledSkillFile);
        console.log('[dry-run] Would write skill to:', targetSkillFile);
        console.log('[dry-run] Would write /avoidgp skill to:', targetAvoidGpFile);
        console.log('[dry-run] Would write /considergp skill to:', targetConsiderGpFile);
        if (installRule) {
          console.log('[dry-run] Would upsert always-on rule in:', opts.ruleFile);
        }
      } else {
        await fs.mkdir(paths.homeDir, { recursive: true });
        await fs.mkdir(opts.skillDir, { recursive: true });
        const skillContent = await fs.readFile(bundledSkillFile, 'utf-8');
        await fs.writeFile(targetSkillFile, skillContent, 'utf-8');

        await fs.mkdir(targetAvoidGpDir, { recursive: true });
        const avoidGpContent = await fs.readFile(bundledAvoidGpFile, 'utf-8');
        await fs.writeFile(targetAvoidGpFile, avoidGpContent, 'utf-8');

        await fs.mkdir(targetConsiderGpDir, { recursive: true });
        const considerGpContent = await fs.readFile(bundledConsiderGpFile, 'utf-8');
        await fs.writeFile(targetConsiderGpFile, considerGpContent, 'utf-8');

        if (installRule) {
          await fs.mkdir(path.dirname(opts.ruleFile), { recursive: true });
          const ruleBlock = await fs.readFile(bundledRuleFile, 'utf-8');
          const existingRule = fsSync.existsSync(opts.ruleFile)
            ? await fs.readFile(opts.ruleFile, 'utf-8')
            : '';
          const updatedRule = upsertMarkedBlock(existingRule, ruleBlock);
          await fs.writeFile(opts.ruleFile, updatedRule, 'utf-8');
        }

        // Ensure selectors.json exists without overwriting existing user/self-healed selectors
        const selectorsExists = fsSync.existsSync(paths.selectorsFile);
        if (!selectorsExists) {
          const orchestrator = new PipelineOrchestrator();
          await orchestrator.selectorStore.resetProvider('gemini');
          await orchestrator.selectorStore.resetProvider('aistudio');
        }

        console.log(`Initialized state directory: ${paths.homeDir}`);
        console.log(`Installed Antigravity skill: ${targetSkillFile}`);
        console.log(`Installed /avoidgp skill:    ${targetAvoidGpFile}`);
        console.log(`Installed /considergp skill: ${targetConsiderGpFile}`);
        if (installRule) {
          console.log(`Installed always-on rule:    ${opts.ruleFile}`);
        }
      }

      console.log('\nAdd the following entry to your Antigravity / MCP client config:\n');
      console.log(JSON.stringify(mcpConfigSnippet, null, 2));
      console.log('\nNext steps:');
      console.log('  1. Run `gemini-pipeline launch-chrome` and sign in to Gemini & AI Studio.');
      console.log('  2. Run `gemini-pipeline doctor` to verify CDP connectivity.');
      console.log('  3. Restart Antigravity to load the `gemini-pipeline` MCP server and skill.');
    });

  // 5. profile (multi-account management)
  const profileCmd = program
    .command('profile')
    .description('Manage multiple signed-in Chrome profiles for automatic quota failover.');

  profileCmd
    .command('add')
    .description('Register a new Chrome profile for multi-account quota failover.')
    .argument('<name>', 'Short profile name (e.g. work, personal, alt2)')
    .option('-p, --port <port>', 'Dedicated CDP port (auto-assigned if omitted)')
    .option('--label <label>', 'Human-readable label for this profile')
    .action(async (name: string, opts) => {
      const paths = getPipelinePaths();
      const store = new ProfileStore(
        paths.profilesFile,
        paths.chromeProfileDir,
        paths.chromeProfilesDir,
        DEFAULT_CDP_PORT,
      );
      const port = opts.port !== undefined ? Number.parseInt(opts.port, 10) : undefined;
      if (port !== undefined && (Number.isNaN(port) || port < 1 || port > 65535)) {
        console.error(`Invalid port: ${opts.port}`);
        process.exit(1);
      }
      try {
        const added = await store.addProfile({ name, port, label: opts.label });
        console.log(`Added profile '${added.name}'`);
        console.log(`  Port:        ${added.port}`);
        console.log(`  Profile Dir: ${added.userDataDir}`);
        console.log(`\nNext step: Run \`gemini-pipeline launch-chrome --profile ${added.name}\` and sign in once.`);
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    });

  profileCmd
    .command('list')
    .description('List all configured Chrome profiles and their quota status.')
    .option('--json', 'Output machine-readable JSON', false)
    .action(async (opts) => {
      const orchestrator = new PipelineOrchestrator();
      const profiles = await orchestrator.listProfiles({ includeDisabled: true });
      if (opts.json) {
        console.log(JSON.stringify(profiles, null, 2));
        return;
      }
      for (const p of profiles) {
        const g = p.quotas.gemini.inCooldown ? 'EXHAUSTED' : 'AVAILABLE';
        const a = p.quotas.aistudio.inCooldown ? 'EXHAUSTED' : 'AVAILABLE';
        console.log(
          `${p.name.padEnd(12)} port=${p.port} [${p.enabled ? 'enabled' : 'disabled'}] | gemini=${g}, aistudio=${a}`,
        );
        console.log(`             dir=${p.userDataDir}`);
      }
    });

  profileCmd
    .command('remove')
    .description('Remove a non-default Chrome profile from profiles.json.')
    .argument('<name>', 'Profile name to remove')
    .action(async (name: string) => {
      const paths = getPipelinePaths();
      const store = new ProfileStore(
        paths.profilesFile,
        paths.chromeProfileDir,
        paths.chromeProfilesDir,
        DEFAULT_CDP_PORT,
      );
      try {
        const removed = await store.removeProfile(name);
        console.log(`Removed profile '${removed.name}' (port ${removed.port}).`);
        console.log(`Note: Chrome profile files were kept at ${removed.userDataDir}`);
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    });

  profileCmd
    .command('rename')
    .description('Rename a non-default Chrome profile (preserves cookies and sessions).')
    .argument('<oldName>', 'Current profile name')
    .argument('<newName>', 'New profile name')
    .action(async (oldName: string, newName: string) => {
      const paths = getPipelinePaths();
      const profileStore = new ProfileStore(
        paths.profilesFile,
        paths.chromeProfileDir,
        paths.chromeProfilesDir,
        DEFAULT_CDP_PORT,
      );
      const quotaStore = new QuotaStore(paths.quotaStateFile);
      const sessionStore = new SessionStore(paths.sessionsFile);
      try {
        const renamed = await profileStore.renameProfile(oldName, newName);
        await quotaStore.renameProfile(oldName, renamed.name);
        await sessionStore.renameProfile(oldName, renamed.name);
        console.log(`Renamed profile '${oldName}' -> '${renamed.name}' (port ${renamed.port}).`);
        console.log(`Note: Chrome profile directory kept at ${renamed.userDataDir}`);
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    });

  // 6. ui
  program
    .command('ui')
    .description('Launch a local web dashboard to view, add, rename, delete, and launch Chrome profiles.')
    .option('-p, --port <port>', 'Local HTTP port for the dashboard', '3847')
    .option('--no-open', 'Do not automatically open the dashboard in your browser')
    .action(async (opts) => {
      const port = Number.parseInt(opts.port, 10);
      if (Number.isNaN(port) || port < 0 || port > 65535) {
        console.error(`Invalid port: ${opts.port}`);
        process.exit(1);
      }
      try {
        const { url } = await startProfileUiServer({
          port,
          openBrowser: opts.open !== false,
        });
        console.log(`Gemini Pipeline Profile Manager running at ${url}`);
        console.log('Press Ctrl+C to stop.');
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    });

  // 7. update
  program
    .command('update')
    .description('Check GitHub for updates, pull (--ff-only), install changed deps, and rebuild dist/.')
    .action(async () => {
      const orchestrator = new PipelineOrchestrator();
      const status = await orchestrator.autoUpdater.checkAndUpdate({ force: true });
      if (!status.isGitRepo) {
        console.log(`Not a git repository: ${status.repoDir}`);
        return;
      }
      if (status.error) {
        console.error(`Update failed: ${status.error}`);
        process.exit(1);
      }
      if (status.autoUpdated) {
        console.log(`Updated gemini-pipeline: ${status.updatedFrom} -> ${status.updatedTo}`);
        console.log('Please close and reopen Antigravity to load the new version.');
      } else if (status.updateAvailable && status.dirtyWorkingTree) {
        console.log(
          `Update available (${status.currentCommit} -> ${status.remoteCommit}), but working tree has uncommitted changes.`,
        );
        console.log(`Commit or stash changes in ${status.repoDir} and run \`gemini-pipeline update\` again.`);
      } else {
        console.log(`Already up to date (${status.currentCommit ?? 'unknown'}).`);
      }
    });

  // 8. serve
  program
    .command('serve')
    .description('Start the gemini-pipeline MCP server over stdio.')
    .option('--cdp-url <url>', 'Chrome CDP endpoint URL')
    .option('--home-dir <dir>', 'Override ~/.gemini-pipeline state directory')
    .action(async (opts) => {
      await startMcpServer({
        cdpEndpoint: opts.cdpUrl,
        homeDir: opts.homeDir,
      });
    });

  return program;
}

function isDirectExecution(): boolean {
  if (!process.argv[1]) return false;
  try {
    return fsSync.realpathSync(process.argv[1]) === fsSync.realpathSync(__filename);
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  createCli().parseAsync(process.argv).catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
