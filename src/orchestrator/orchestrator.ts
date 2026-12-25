import { CdpClient } from '../browser/cdp-client.js';
import { inspectLiveDom } from '../browser/dom-inspector.js';
import { SelectorResolver } from '../browser/selector-resolver.js';
import { DEFAULT_CDP_PORT, getDefaultCdpEndpoint, getPipelinePaths } from '../config/paths.js';
import { AiStudioProvider } from '../providers/aistudio-provider.js';
import {
  isAuthRedirectUrl,
  matchCaptchaUrl,
  type ProviderDriver,
} from '../providers/base-provider.js';
import { GeminiWebProvider } from '../providers/gemini-provider.js';
import { ProfileStore } from '../state/profile-store.js';
import { QuotaStore } from '../state/quota-store.js';
import { SelectorStore } from '../state/selector-store.js';
import { SessionStore } from '../state/session-store.js';
import { AutoUpdater } from '../updater/auto-updater.js';
import {
  AuthRequiredError,
  CaptchaRequiredError,
  DelegateTaskInputSchema,
  PromptTruncatedError,
  ProviderTransientError,
  QuotaExhaustedError,
  type DelegateTaskInput,
  type DelegateTaskResult,
  type DomInspectionResult,
  type McpAlert,
  type PipelineStatus,
  type ProfileRecord,
  type ProviderName,
  type ProviderQuotaState,
  type ProviderSelectorEntry,
  type SelectorRole,
  type SessionRecord,
} from '../types.js';
import {
  buildPromptWithFiles,
  loadAttachedFiles,
  MULTI_FILE_FORMAT_INSTRUCTIONS,
  writeMultiFileOutputs,
  writeOutputToFile,
} from './file-passthrough.js';

export interface OrchestratorDependencies {
  homeDir?: string;
  cdpEndpoint?: string;
  cdpClient?: CdpClient;
  sessionStore?: SessionStore;
  selectorStore?: SelectorStore;
  quotaStore?: QuotaStore;
  profileStore?: ProfileStore;
  autoUpdater?: AutoUpdater;
  providers?: Record<ProviderName, ProviderDriver>;
  profileProviders?: Record<string, Record<ProviderName, ProviderDriver>>;
}

interface ProfileRuntime {
  cdp: CdpClient;
  providers: Record<ProviderName, ProviderDriver>;
}

const DEFAULT_TIMEOUT_MS = 180_000;

function parsePortFromEndpoint(endpoint: string): number {
  try {
    const parsed = new URL(endpoint);
    if (parsed.port) {
      const p = Number.parseInt(parsed.port, 10);
      if (!Number.isNaN(p) && p > 0 && p <= 65535) return p;
    }
  } catch {
    // fallback to default
  }
  return DEFAULT_CDP_PORT;
}

export class PipelineOrchestrator {
  public readonly stateDir: string;
  public readonly cdp: CdpClient;
  public readonly sessionStore: SessionStore;
  public readonly selectorStore: SelectorStore;
  public readonly quotaStore: QuotaStore;
  public readonly profileStore: ProfileStore;
  public readonly autoUpdater: AutoUpdater;
  private readonly providers: Record<ProviderName, ProviderDriver>;
  private readonly profileProvidersOverride: Record<string, Record<ProviderName, ProviderDriver>>;
  private readonly resolver: SelectorResolver;
  private readonly runtimeCache = new Map<string, ProfileRuntime>();

  constructor(deps: OrchestratorDependencies = {}) {
    const paths = getPipelinePaths(deps.homeDir);
    this.stateDir = paths.homeDir;
    const defaultEndpoint = deps.cdpEndpoint ?? getDefaultCdpEndpoint();
    this.cdp = deps.cdpClient ?? new CdpClient(defaultEndpoint, { profileDir: paths.chromeProfileDir });
    this.sessionStore = deps.sessionStore ?? new SessionStore(paths.sessionsFile);
    this.selectorStore = deps.selectorStore ?? new SelectorStore(paths.selectorsFile);
    this.quotaStore = deps.quotaStore ?? new QuotaStore(paths.quotaStateFile);
    this.profileStore =
      deps.profileStore ??
      new ProfileStore(
        paths.profilesFile,
        paths.chromeProfileDir,
        paths.chromeProfilesDir,
        parsePortFromEndpoint(this.cdp.endpoint),
      );
    this.resolver = new SelectorResolver(this.selectorStore);
    this.autoUpdater = deps.autoUpdater ?? new AutoUpdater();
    this.profileProvidersOverride = deps.profileProviders ?? {};

    if (deps.providers) {
      this.providers = deps.providers;
    } else {
      this.providers = {
        gemini: new GeminiWebProvider(this.cdp, this.resolver),
        aistudio: new AiStudioProvider(this.cdp, this.resolver),
      };
    }

    this.runtimeCache.set('default', {
      cdp: this.cdp,
      providers: this.providers,
    });
  }

  private getRuntimeForProfile(profile: ProfileRecord): ProfileRuntime {
    const cached = this.runtimeCache.get(profile.name);
    if (cached) return cached;

    const cdp = new CdpClient(`http://127.0.0.1:${profile.port}`, {
      profileDir: profile.userDataDir,
    });
    const override = this.profileProvidersOverride[profile.name];
    const providers: Record<ProviderName, ProviderDriver> = override ?? {
      gemini: new GeminiWebProvider(cdp, this.resolver),
      aistudio: new AiStudioProvider(cdp, this.resolver),
    };
    const runtime: ProfileRuntime = { cdp, providers };
    this.runtimeCache.set(profile.name, runtime);
    return runtime;
  }

  async delegateTask(rawInput: DelegateTaskInput): Promise<DelegateTaskResult> {
    const startedAt = Date.now();
    const input = DelegateTaskInputSchema.parse(rawInput);
    const timeoutMs = input.timeout_ms ?? DEFAULT_TIMEOUT_MS;

    if (input.output_file && input.output_dir) {
      throw new Error("Specify either 'output_file' or 'output_dir', not both.");
    }

    const effectivePrompt = input.output_dir
      ? `${input.prompt}\n\n---\n${MULTI_FILE_FORMAT_INSTRUCTIONS}`
      : input.prompt;

    // 1. Disk pass-through for input files (only defer binary-file errors; fail fast on missing/oversized files)
    let attachedFiles: Awaited<ReturnType<typeof loadAttachedFiles>> = [];
    let deferredBinaryError: unknown;
    let fullPrompt = effectivePrompt;
    if (input.file_paths && input.file_paths.length > 0) {
      try {
        attachedFiles = await loadAttachedFiles(input.file_paths);
        fullPrompt = buildPromptWithFiles(effectivePrompt, attachedFiles);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/binary file/i.test(msg)) {
          deferredBinaryError = err;
        } else {
          throw err;
        }
      }
    }

    // 2. Resolve existing session if session_id was supplied
    let existingSession: SessionRecord | undefined;
    if (input.session_id) {
      existingSession = await this.sessionStore.getSession(input.session_id);
      if (!existingSession) {
        throw new Error(
          `Session '${input.session_id}' not found. Call list_sessions to inspect active sessions.`,
        );
      }
      if (existingSession.closed) {
        throw new Error(
          `Session '${input.session_id}' is already closed. Omit session_id to start a new chat.`,
        );
      }
      if (input.provider !== 'auto' && input.provider !== existingSession.provider) {
        throw new Error(
          `Session '${input.session_id}' belongs to '${existingSession.provider}', which conflicts with requested provider '${input.provider}'.`,
        );
      }
      const sessionProfile = existingSession.profile ?? 'default';
      if (input.profile && input.profile.trim().toLowerCase() !== sessionProfile) {
        throw new Error(
          `Session '${input.session_id}' belongs to profile '${sessionProfile}', which conflicts with requested profile '${input.profile}'.`,
        );
      }
    }

    // 3. Resolve candidate profiles & build ordered (profile, provider) failover list
    let candidateProfiles: ProfileRecord[];
    if (input.profile) {
      const requested = await this.profileStore.getProfile(input.profile);
      if (!requested) {
        throw new Error(
          `Profile '${input.profile}' not found. Use list_profiles or 'gemini-pipeline profile add ${input.profile}'.`,
        );
      }
      if (!requested.enabled) {
        throw new Error(`Profile '${requested.name}' is disabled.`);
      }
      candidateProfiles = [requested];
    } else {
      const enabled = await this.profileStore.listProfiles({ includeDisabled: false });
      if (enabled.length === 0) {
        throw new Error('No enabled Chrome profiles configured.');
      }
      if (existingSession) {
        const sessionProfileName = existingSession.profile ?? 'default';
        const match = enabled.find((p) => p.name === sessionProfileName);
        candidateProfiles = match
          ? [match, ...enabled.filter((p) => p.name !== sessionProfileName)]
          : enabled;
      } else {
        candidateProfiles = enabled;
      }
    }

    const candidates: Array<{ profile: ProfileRecord; provider: ProviderName }> = [];
    for (const profile of candidateProfiles) {
      if (input.provider === 'auto') {
        const isSessionProfile =
          existingSession && (existingSession.profile ?? 'default') === profile.name;
        if (isSessionProfile && existingSession?.provider === 'aistudio') {
          candidates.push({ profile, provider: 'aistudio' });
          candidates.push({ profile, provider: 'gemini' });
        } else {
          candidates.push({ profile, provider: 'gemini' });
          candidates.push({ profile, provider: 'aistudio' });
        }
      } else {
        candidates.push({ profile, provider: input.provider });
      }
    }

    // 4. Execute through candidates with automatic cooldown skip & live quota failover
    let failoverOccurred = false;
    const failoverReasons: string[] = [];
    let lastQuotaError: QuotaExhaustedError | undefined;
    let activeProfile: ProfileRecord | undefined;
    let activeProvider: ProviderName | undefined;
    let execResult:
      | Awaited<ReturnType<ProviderDriver['execute']>>
      | undefined;
    let usedExistingSession = false;
    let pendingFinalUrl: string | undefined;
    let savedSessionId: string | undefined;

    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i]!;
      const available = await this.quotaStore.isProviderAvailable(
        cand.provider,
        undefined,
        cand.profile.name,
      );

      if (!available) {
        failoverOccurred = true;
        failoverReasons.push(
          `${cand.profile.name}/${cand.provider} is in quota cooldown`,
        );
        await this.quotaStore.recordFailover(cand.provider, cand.profile.name);
        continue;
      }

      // If binary file cannot be inlined as text on AI Studio, skip or fail clearly
      if (deferredBinaryError && cand.provider === 'aistudio') {
        const hasMore = i < candidates.length - 1;
        if (hasMore) {
          continue;
        }
        throw deferredBinaryError;
      }

      const canReuseSession =
        existingSession !== undefined &&
        (existingSession.profile ?? 'default') === cand.profile.name &&
        existingSession.provider === cand.provider;

      const runtime = this.getRuntimeForProfile(cand.profile);
      const remainingMs = Math.max(15_000, timeoutMs - (Date.now() - startedAt));
      const hasFallback = i < candidates.length - 1;
      // Cap Gemini's attempt timeout when a fallback exists so a stalled Gemini tab fails over promptly
      const attemptTimeoutMs =
        cand.provider === 'gemini' && hasFallback
          ? Math.min(remainingMs, 75_000)
          : remainingMs;

      try {
        execResult = await runtime.providers[cand.provider].execute({
          prompt: fullPrompt,
          rawPrompt: effectivePrompt,
          filePaths: input.file_paths,
          requireNativeUpload: Boolean(deferredBinaryError),
          mode: cand.provider === 'gemini' ? input.mode : undefined,
          thinkingLevel: cand.provider === 'aistudio' ? input.thinking_level : undefined,
          model: input.model,
          sessionUrl: canReuseSession ? existingSession?.url : undefined,
          newChat: !canReuseSession,
          timeoutMs: attemptTimeoutMs,
          onFinalUrlResolved: (resolvedUrl: string) => {
            if (savedSessionId) {
              void this.sessionStore
                .touchSession(savedSessionId, { url: resolvedUrl, incrementMessages: false })
                .catch(() => {});
            } else {
              pendingFinalUrl = resolvedUrl;
            }
          },
        });
        activeProfile = cand.profile;
        activeProvider = cand.provider;
        usedExistingSession = canReuseSession;
        break;
      } catch (err) {
        if (err instanceof PromptTruncatedError) {
          const hasMore = i < candidates.length - 1;
          if (hasMore) {
            failoverOccurred = true;
            failoverReasons.push(
              `${cand.profile.name}/${cand.provider} prompt limit exceeded: ${err.message}`,
            );
            continue;
          }
          throw err;
        }
        if (err instanceof ProviderTransientError) {
          const hasMore = i < candidates.length - 1;
          if (hasMore) {
            failoverOccurred = true;
            failoverReasons.push(
              `${cand.profile.name}/${cand.provider} transient error: ${err.message}`,
            );
            continue;
          }
          throw err;
        }
        if (err instanceof QuotaExhaustedError) {
          lastQuotaError = err;
          await this.quotaStore.recordQuotaExhausted(
            cand.provider,
            err.message,
            undefined,
            undefined,
            cand.profile.name,
          );
          const hasMore = i < candidates.length - 1;
          if (hasMore) {
            failoverOccurred = true;
            failoverReasons.push(
              `${cand.profile.name}/${cand.provider} quota exhausted: ${err.message}`,
            );
            await this.quotaStore.recordFailover(cand.provider, cand.profile.name);
            continue;
          }
          throw err;
        }
        // AuthRequiredError, CaptchaRequiredError, SelectorNotFoundError, etc. fail fast
        throw err;
      }
    }

    if (!execResult || !activeProfile || !activeProvider) {
      throw (
        lastQuotaError ??
        new QuotaExhaustedError(
          candidates[0]?.provider ?? 'gemini',
          `All configured profiles/providers are currently in quota cooldown (${failoverReasons.join('; ')}).`,
        )
      );
    }

    await this.quotaStore.recordSuccess(activeProvider, activeProfile.name);

    // 5. Persist session state
    const isNewSession = !usedExistingSession;
    const effectiveUrl = pendingFinalUrl ?? execResult.url;
    let session: SessionRecord;
    if (usedExistingSession && existingSession) {
      session =
        (await this.sessionStore.touchSession(existingSession.id, {
          url: effectiveUrl,
          model: execResult.modelSelected ?? existingSession.model,
          label: input.session_label,
        })) ?? existingSession;
    } else {
      session = await this.sessionStore.createSession({
        profile: activeProfile.name,
        provider: activeProvider,
        url: effectiveUrl,
        model: execResult.modelSelected,
        label: input.session_label,
      });
    }
    savedSessionId = session.id;

    // 6. Optional disk pass-through for output
    let outputFile: string | undefined;
    let outputDir: string | undefined;
    let outputFiles: Array<{ path: string; bytes: number; lines: number }> | undefined;
    let outputSummary: string | undefined;
    let outputBytes: number | undefined;
    let outputLines: number | undefined;
    let responseBody: string | undefined = execResult.response;

    if (input.output_file) {
      const written = await writeOutputToFile(input.output_file, execResult.response);
      outputFile = written.resolvedPath;
      outputSummary = written.summary;
      outputBytes = written.bytes;
      outputLines = written.lines;
      responseBody = undefined; // Keep Antigravity's context window clean
    } else if (input.output_dir) {
      const written = await writeMultiFileOutputs(input.output_dir, execResult.response);
      outputDir = written.resolvedDir;
      outputFiles = written.files;
      outputSummary = written.summary;
      outputBytes = written.files.reduce((sum, f) => sum + f.bytes, 0);
      outputLines = written.files.reduce((sum, f) => sum + f.lines, 0);
      responseBody = undefined; // Keep Antigravity's context window clean
    }

    const mcpAlerts: McpAlert[] = [...this.autoUpdater.getAlerts()];
    if (execResult.healedSelectors.length > 0) {
      mcpAlerts.push({
        severity: 'suggestion',
        code: 'DOM_SELECTORS_HEALED',
        message: `Default DOM selectors were stale and auto-healed for: ${execResult.healedSelectors.map((h) => h.role).join(', ')}. Consider updating src/config/default-selectors.ts and pushing to GitHub.`,
        repoDir: this.autoUpdater.repoDir,
      });
    }

    return {
      success: true,
      profile: activeProfile.name,
      profileRequested: input.profile,
      provider: activeProvider,
      requestedProvider: input.provider,
      failoverOccurred,
      failoverReason: failoverReasons.length > 0 ? failoverReasons.join('; ') : undefined,
      modeRequested: input.mode,
      modeSelected: execResult.modeSelected,
      thinkingLevelRequested: input.thinking_level,
      modelRequested: input.model,
      modelSelected: execResult.modelSelected,
      modelSelectionWarning: execResult.modelSelectionWarning,
      sessionId: session.id,
      sessionUrl: session.url,
      isNewSession,
      response: responseBody,
      outputFile,
      outputDir,
      outputFiles,
      outputSummary,
      outputBytes,
      outputLines,
      attachedFiles:
        attachedFiles.length > 0
          ? attachedFiles.map((f) => ({ path: f.requestedPath, bytes: f.bytes }))
          : undefined,
      durationMs: Date.now() - startedAt,
      healedSelectors: execResult.healedSelectors.length > 0 ? execResult.healedSelectors : undefined,
      mcpAlerts: mcpAlerts.length > 0 ? mcpAlerts : undefined,
    };
  }

  async listProfiles(options?: {
    includeDisabled?: boolean;
  }): Promise<
    Array<
      ProfileRecord & {
        quotas: Record<ProviderName, ProviderQuotaState & { inCooldown: boolean }>;
      }
    >
  > {
    const profiles = await this.profileStore.listProfiles(options);
    const summaries = await this.quotaStore.getProfileSummaries(profiles.map((p) => p.name));
    return profiles.map((p) => ({
      ...p,
      quotas: summaries[p.name]!,
    }));
  }

  async listSessions(filter?: {
    profile?: string;
    provider?: ProviderName;
    includeClosed?: boolean;
  }): Promise<SessionRecord[]> {
    return this.sessionStore.listSessions(filter);
  }

  async closeSession(
    sessionId: string,
    options?: { closeTab?: boolean },
  ): Promise<{ session: SessionRecord; tabClosed: boolean }> {
    const existing = await this.sessionStore.getSession(sessionId);
    if (!existing) {
      throw new Error(`Session '${sessionId}' not found.`);
    }

    let tabClosed = false;
    if (options?.closeTab) {
      try {
        const profileName = existing.profile ?? 'default';
        const profile = await this.profileStore.getProfile(profileName);
        const cdp = profile ? this.getRuntimeForProfile(profile).cdp : this.cdp;
        tabClosed = await cdp.closeTabByUrl(existing.url);
      } catch {
        tabClosed = false;
      }
    }

    const updated = (await this.sessionStore.closeSession(sessionId)) ?? existing;
    return { session: updated, tabClosed };
  }

  async getStatus(): Promise<PipelineStatus> {
    const [cdpCheck, quotas, allSessions, selectorData, profiles] = await Promise.all([
      this.cdp.checkConnection(),
      this.quotaStore.getSummary(),
      this.sessionStore.listSessions({ includeClosed: true }),
      this.selectorStore.load(),
      this.listProfiles({ includeDisabled: true }),
    ]);

    const activeSessions = allSessions.filter((s) => !s.closed);

    const updateStatus = this.autoUpdater.getStatus();
    const mcpAlerts = this.autoUpdater.getAlerts();

    return {
      cdpEndpoint:
        typeof this.cdp.getActiveEndpoint === 'function'
          ? this.cdp.getActiveEndpoint()
          : this.cdp.endpoint,
      cdpConnected: cdpCheck.connected,
      cdpError: cdpCheck.error,
      tabs: cdpCheck.tabs,
      quotas,
      sessions: {
        total: allSessions.length,
        active: activeSessions.length,
        byProvider: {
          gemini: activeSessions.filter((s) => s.provider === 'gemini').length,
          aistudio: activeSessions.filter((s) => s.provider === 'aistudio').length,
        },
      },
      selectors: {
        gemini: {
          updatedAt: selectorData.providers.gemini.updatedAt,
          source: selectorData.providers.gemini.source,
        },
        aistudio: {
          updatedAt: selectorData.providers.aistudio.updatedAt,
          source: selectorData.providers.aistudio.source,
        },
      },
      profiles,
      repoDir: this.autoUpdater.repoDir,
      updateStatus,
      mcpAlerts: mcpAlerts.length > 0 ? mcpAlerts : undefined,
      stateDir: this.stateDir,
    };
  }

  async inspectDom(
    provider: ProviderName,
    options?: { autoApply?: boolean; profile?: string },
  ): Promise<DomInspectionResult> {
    let cdp = this.cdp;
    if (options?.profile) {
      const profile = await this.profileStore.getProfile(options.profile);
      if (!profile) {
        throw new Error(`Profile '${options.profile}' not found.`);
      }
      cdp = this.getRuntimeForProfile(profile).cdp;
    }

    const page = await cdp.getOrOpenPage(provider, { newChat: false });
    await page.waitForTimeout(1000);

    const currentUrl = page.url();
    if (isAuthRedirectUrl(currentUrl)) {
      throw new AuthRequiredError(provider, currentUrl);
    }
    const captchaSignal = matchCaptchaUrl(currentUrl);
    if (captchaSignal) {
      throw new CaptchaRequiredError(provider, currentUrl, captchaSignal);
    }

    const selectors = await this.selectorStore.getSelectors(provider);
    const report = await inspectLiveDom(page, provider, selectors);

    if (options?.autoApply && Object.keys(report.suggestedUpdates).length > 0) {
      await this.selectorStore.updateSelectors(provider, report.suggestedUpdates, {
        source: 'self-healed',
        merge: true,
      });
    }

    return report;
  }

  async updateSelectors(
    provider: ProviderName,
    updates?: Partial<Record<SelectorRole, string[]>>,
    options?: { merge?: boolean; reset?: boolean },
  ): Promise<ProviderSelectorEntry> {
    if (options?.reset) {
      return this.selectorStore.resetProvider(provider);
    }
    if (!updates || Object.keys(updates).length === 0) {
      throw new Error('Provide at least one selector role to update, or set reset=true.');
    }
    return this.selectorStore.updateSelectors(provider, updates, {
      source: 'manual',
      merge: options?.merge ?? true,
    });
  }
}
