import os from 'node:os';
import path from 'node:path';

export const DEFAULT_CDP_PORT = 9333;

export interface PipelinePaths {
  homeDir: string;
  sessionsFile: string;
  selectorsFile: string;
  quotaStateFile: string;
  profilesFile: string;
  chromeProfileDir: string;
  chromeProfilesDir: string;
}

/**
 * Resolves the ~/.gemini-pipeline directory and its state files.
 * Respects GEMINI_PIPELINE_HOME env var or explicit override for isolated testing/profiles.
 */
export function getPipelinePaths(overrideHomeDir?: string): PipelinePaths {
  const homeDir =
    overrideHomeDir ??
    process.env.GEMINI_PIPELINE_HOME ??
    path.join(os.homedir(), '.gemini-pipeline');

  return {
    homeDir,
    sessionsFile: path.join(homeDir, 'sessions.json'),
    selectorsFile: path.join(homeDir, 'selectors.json'),
    quotaStateFile: path.join(homeDir, 'quota-state.json'),
    profilesFile: path.join(homeDir, 'profiles.json'),
    chromeProfileDir: path.join(homeDir, 'chrome-profile'),
    chromeProfilesDir: path.join(homeDir, 'chrome-profiles'),
  };
}

export function getDefaultCdpEndpoint(): string {
  if (process.env.GEMINI_PIPELINE_CDP_URL) {
    return process.env.GEMINI_PIPELINE_CDP_URL;
  }
  const port = process.env.GEMINI_PIPELINE_CDP_PORT ?? String(DEFAULT_CDP_PORT);
  return `http://127.0.0.1:${port}`;
}
