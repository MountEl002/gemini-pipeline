import { z } from 'zod';

export const ProviderNameSchema = z.enum(['gemini', 'aistudio']);
export type ProviderName = z.infer<typeof ProviderNameSchema>;

export const ProviderPreferenceSchema = z.enum(['auto', 'gemini', 'aistudio']);
export type ProviderPreference = z.infer<typeof ProviderPreferenceSchema>;

export const GeminiModeSchema = z.enum(['chat', 'task']);
export type GeminiMode = z.infer<typeof GeminiModeSchema>;

export const ThinkingLevelSchema = z.enum(['low', 'medium', 'high']);
export type ThinkingLevel = z.infer<typeof ThinkingLevelSchema>;

export const SelectorRoleSchema = z.enum([
  'promptInput',
  'sendButton',
  'stopButton',
  'responseContainer',
  'modelSelector',
  'modelOption',
  'newChatButton',
  'quotaBanner',
  'fileUploadInput',
  'chatModeButton',
  'taskModeButton',
]);
export type SelectorRole = z.infer<typeof SelectorRoleSchema>;

export const SELECTOR_ROLES: readonly SelectorRole[] = SelectorRoleSchema.options;

export type ProviderSelectors = Record<SelectorRole, string[]>;

export interface ProviderSelectorEntry {
  selectors: ProviderSelectors;
  updatedAt: string;
  source: 'default' | 'self-healed' | 'manual';
}

export interface SelectorStoreData {
  version: number;
  updatedAt: string;
  providers: Record<ProviderName, ProviderSelectorEntry>;
}

export interface SessionRecord {
  id: string;
  profile?: string;
  provider: ProviderName;
  model?: string;
  url: string;
  label?: string;
  createdAt: string;
  lastUsedAt: string;
  messageCount: number;
  closed: boolean;
}

export interface ProfileRecord {
  name: string;
  port: number;
  userDataDir: string;
  label?: string;
  enabled: boolean;
  createdAt: string;
}

export interface ProfileStoreData {
  version: number;
  updatedAt: string;
  profiles: ProfileRecord[];
}

export interface SessionStoreData {
  version: number;
  updatedAt: string;
  sessions: SessionRecord[];
}

export interface ProviderQuotaState {
  provider: ProviderName;
  status: 'available' | 'exhausted';
  exhaustedAt?: string;
  cooldownUntil?: string;
  lastError?: string;
  consecutiveFailures: number;
  totalRequests: number;
  totalFailovers: number;
}

export interface QuotaStoreData {
  version: number;
  updatedAt: string;
  providers: Record<ProviderName, ProviderQuotaState>;
  profiles?: Record<string, Record<ProviderName, ProviderQuotaState>>;
}

export const DelegateTaskInputSchema = z.object({
  prompt: z.string().min(1, 'Prompt must not be empty'),
  file_paths: z.array(z.string().min(1)).optional(),
  output_file: z.string().min(1).optional(),
  output_dir: z.string().min(1).optional(),
  profile: z.string().min(1).optional(),
  provider: ProviderPreferenceSchema.default('auto'),
  mode: GeminiModeSchema.optional(),
  thinking_level: ThinkingLevelSchema.optional(),
  model: z.string().min(1).optional(),
  session_id: z.string().min(1).optional(),
  session_label: z.string().min(1).optional(),
  timeout_ms: z.number().int().min(5000).max(900000).optional(),
});
export type DelegateTaskInput = z.infer<typeof DelegateTaskInputSchema>;

export interface McpAlert {
  severity: 'critical' | 'suggestion' | 'update';
  code: string;
  message: string;
  suggestedAction?: string;
  repoDir?: string;
}

export interface UpdateStatus {
  repoDir: string;
  isGitRepo: boolean;
  currentCommit?: string;
  remoteCommit?: string;
  updateAvailable: boolean;
  autoUpdated: boolean;
  restartRequired: boolean;
  updatedFrom?: string;
  updatedTo?: string;
  dirtyWorkingTree?: boolean;
  lastCheckedAt?: string;
  error?: string;
}

export interface DelegateTaskResult {
  success: boolean;
  profile: string;
  profileRequested?: string;
  provider: ProviderName;
  requestedProvider: ProviderPreference;
  failoverOccurred: boolean;
  failoverReason?: string;
  modeRequested?: GeminiMode;
  modeSelected?: GeminiMode;
  thinkingLevelRequested?: ThinkingLevel;
  modelRequested?: string;
  modelSelected?: string;
  modelSelectionWarning?: string;
  sessionId: string;
  sessionUrl: string;
  isNewSession: boolean;
  response?: string;
  outputFile?: string;
  outputDir?: string;
  outputFiles?: Array<{ path: string; bytes: number; lines: number }>;
  outputSummary?: string;
  outputBytes?: number;
  outputLines?: number;
  attachedFiles?: Array<{ path: string; bytes: number }>;
  durationMs: number;
  healedSelectors?: Array<{ role: SelectorRole; selector: string }>;
  mcpAlerts?: McpAlert[];
}

export interface DomElementCandidate {
  tag: string;
  role?: string;
  ariaLabel?: string;
  placeholder?: string;
  testId?: string;
  id?: string;
  className?: string;
  text?: string;
  contentEditable?: boolean;
  visible: boolean;
  suggestedSelector: string;
}

export interface SelectorHealthEntry {
  role: SelectorRole;
  configured: string[];
  matchedSelector: string | null;
  matchCount: number;
  status: 'ok' | 'missing';
}

export interface DomInspectionResult {
  provider: ProviderName;
  url: string;
  title: string;
  inspectedAt: string;
  selectorHealth: SelectorHealthEntry[];
  suggestedUpdates: Partial<Record<SelectorRole, string[]>>;
  candidates: {
    inputs: DomElementCandidate[];
    buttons: DomElementCandidate[];
    responses: DomElementCandidate[];
    banners: DomElementCandidate[];
  };
}

export interface TabSummary {
  url: string;
  title: string;
  provider?: ProviderName;
}

export interface PipelineStatus {
  cdpEndpoint: string;
  cdpConnected: boolean;
  cdpError?: string;
  tabs: TabSummary[];
  quotas: Record<ProviderName, ProviderQuotaState & { inCooldown: boolean }>;
  sessions: {
    total: number;
    active: number;
    byProvider: Record<ProviderName, number>;
  };
  selectors: Record<ProviderName, { updatedAt: string; source: string }>;
  profiles?: Array<
    ProfileRecord & {
      quotas: Record<ProviderName, ProviderQuotaState & { inCooldown: boolean }>;
    }
  >;
  repoDir?: string;
  updateStatus?: UpdateStatus;
  mcpAlerts?: McpAlert[];
  stateDir: string;
}

export class QuotaExhaustedError extends Error {
  public readonly provider: ProviderName;
  public readonly matchedPattern?: string;

  constructor(provider: ProviderName, message: string, matchedPattern?: string) {
    super(message);
    this.name = 'QuotaExhaustedError';
    this.provider = provider;
    this.matchedPattern = matchedPattern;
  }
}

export class SelectorNotFoundError extends Error {
  public readonly provider: ProviderName;
  public readonly role: SelectorRole;
  public readonly triedSelectors: string[];

  constructor(provider: ProviderName, role: SelectorRole, triedSelectors: string[]) {
    super(
      `Could not locate '${role}' element on ${provider}. Tried ${triedSelectors.length} selectors. Run inspect_dom and update_selectors to adapt to DOM changes.`,
    );
    this.name = 'SelectorNotFoundError';
    this.provider = provider;
    this.role = role;
    this.triedSelectors = triedSelectors;
  }
}

export class AuthRequiredError extends Error {
  public readonly provider: ProviderName;
  public readonly url: string;

  constructor(provider: ProviderName, url: string, message?: string) {
    super(
      message ??
        `Authentication required for ${provider} (current URL: ${url}). Please sign in to your Google account manually in the Chrome window launched by \`gemini-pipeline launch-chrome\`, then retry.`,
    );
    this.name = 'AuthRequiredError';
    this.provider = provider;
    this.url = url;
  }
}

export class CaptchaRequiredError extends Error {
  public readonly provider: ProviderName;
  public readonly url: string;
  public readonly matchedSignal?: string;

  constructor(provider: ProviderName, url: string, matchedSignal?: string, message?: string) {
    super(
      message ??
        `CAPTCHA or human verification detected for ${provider} (current URL: ${url}${matchedSignal ? `, signal: ${matchedSignal}` : ''}). Please complete the verification manually in the Chrome window, then retry.`,
    );
    this.name = 'CaptchaRequiredError';
    this.provider = provider;
    this.url = url;
    this.matchedSignal = matchedSignal;
  }
}

export class PromptTruncatedError extends Error {
  public readonly provider: ProviderName;
  public readonly expectedLength: number;
  public readonly actualLength: number;

  constructor(provider: ProviderName, expectedLength: number, actualLength: number, message?: string) {
    super(
      message ??
        `Prompt would be or was truncated on ${provider} (expected ${expectedLength} chars, actual ${actualLength} chars).`,
    );
    this.name = 'PromptTruncatedError';
    this.provider = provider;
    this.expectedLength = expectedLength;
    this.actualLength = actualLength;
  }
}

export class ProviderTransientError extends Error {
  public readonly provider: ProviderName;

  constructor(provider: ProviderName, message: string) {
    super(message);
    this.name = 'ProviderTransientError';
    this.provider = provider;
  }
}
