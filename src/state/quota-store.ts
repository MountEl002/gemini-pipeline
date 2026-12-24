import type { ProviderName, ProviderQuotaState, QuotaStoreData } from '../types.js';
import { readJsonFile, updateJsonFile } from './json-store.js';

const DEFAULT_COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes default quota cooldown

function createDefaultProviderState(provider: ProviderName): ProviderQuotaState {
  return {
    provider,
    status: 'available',
    consecutiveFailures: 0,
    totalRequests: 0,
    totalFailovers: 0,
  };
}

function createDefaultProviderMap(): Record<ProviderName, ProviderQuotaState> {
  return {
    gemini: createDefaultProviderState('gemini'),
    aistudio: createDefaultProviderState('aistudio'),
  };
}

function createDefaultStore(): QuotaStoreData {
  const defaultMap = createDefaultProviderMap();
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    providers: defaultMap,
    profiles: {
      default: {
        gemini: { ...defaultMap.gemini },
        aistudio: { ...defaultMap.aistudio },
      },
    },
  };
}

function normalizeProviderMap(
  raw?: Partial<Record<ProviderName, Partial<ProviderQuotaState>>>,
): Record<ProviderName, ProviderQuotaState> {
  return {
    gemini: {
      ...createDefaultProviderState('gemini'),
      ...(raw?.gemini ?? {}),
      provider: 'gemini',
    },
    aistudio: {
      ...createDefaultProviderState('aistudio'),
      ...(raw?.aistudio ?? {}),
      provider: 'aistudio',
    },
  };
}

function normalizeStore(raw: QuotaStoreData): QuotaStoreData {
  const profiles: Record<string, Record<ProviderName, ProviderQuotaState>> = {};
  if (raw.profiles && typeof raw.profiles === 'object') {
    for (const [profileName, map] of Object.entries(raw.profiles)) {
      profiles[profileName] = normalizeProviderMap(map);
    }
  }
  if (!profiles.default) {
    profiles.default = normalizeProviderMap(raw.providers);
  }

  return {
    version: typeof raw.version === 'number' ? raw.version : 1,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
    providers: profiles.default,
    profiles,
  };
}

function ensureProfileMap(
  store: QuotaStoreData,
  profile: string,
): Record<ProviderName, ProviderQuotaState> {
  if (!store.profiles) {
    store.profiles = { default: normalizeProviderMap(store.providers) };
  }
  if (!store.profiles[profile]) {
    store.profiles[profile] = createDefaultProviderMap();
  }
  if (profile === 'default') {
    store.providers = store.profiles.default!;
  }
  return store.profiles[profile]!;
}

export class QuotaStore {
  constructor(
    private readonly filePath: string,
    private readonly defaultCooldownMs: number = DEFAULT_COOLDOWN_MS,
  ) {}

  async load(): Promise<QuotaStoreData> {
    const raw = await readJsonFile<QuotaStoreData>(this.filePath, createDefaultStore);
    return normalizeStore(raw);
  }

  /**
   * Returns true if the provider is currently marked exhausted AND its cooldown has not expired.
   */
  isInCooldown(state: ProviderQuotaState, nowMs: number = Date.now()): boolean {
    if (state.status !== 'exhausted') return false;
    if (!state.cooldownUntil) return true;
    const untilMs = Date.parse(state.cooldownUntil);
    if (Number.isNaN(untilMs)) return false;
    return nowMs < untilMs;
  }

  async isProviderAvailable(
    provider: ProviderName,
    nowMs: number = Date.now(),
    profile: string = 'default',
  ): Promise<boolean> {
    const store = await this.load();
    const map = ensureProfileMap(store, profile);
    return !this.isInCooldown(map[provider], nowMs);
  }

  async recordSuccess(
    provider: ProviderName,
    profile: string = 'default',
  ): Promise<ProviderQuotaState> {
    return updateJsonFile(this.filePath, createDefaultStore, (raw) => {
      const store = normalizeStore(raw);
      const map = ensureProfileMap(store, profile);
      const state = map[provider];
      state.status = 'available';
      state.exhaustedAt = undefined;
      state.cooldownUntil = undefined;
      state.lastError = undefined;
      state.consecutiveFailures = 0;
      state.totalRequests += 1;
      store.updatedAt = new Date().toISOString();
      return { data: store, result: state };
    });
  }

  async recordQuotaExhausted(
    provider: ProviderName,
    reason: string,
    cooldownMs: number = this.defaultCooldownMs,
    nowMs: number = Date.now(),
    profile: string = 'default',
  ): Promise<ProviderQuotaState> {
    return updateJsonFile(this.filePath, createDefaultStore, (raw) => {
      const store = normalizeStore(raw);
      const map = ensureProfileMap(store, profile);
      const state = map[provider];
      state.status = 'exhausted';
      state.exhaustedAt = new Date(nowMs).toISOString();
      state.cooldownUntil = new Date(nowMs + cooldownMs).toISOString();
      state.lastError = reason;
      state.consecutiveFailures += 1;
      state.totalRequests += 1;
      store.updatedAt = new Date().toISOString();
      return { data: store, result: state };
    });
  }

  async recordFailover(fromProvider: ProviderName, profile: string = 'default'): Promise<void> {
    await updateJsonFile(this.filePath, createDefaultStore, (raw) => {
      const store = normalizeStore(raw);
      const map = ensureProfileMap(store, profile);
      map[fromProvider].totalFailovers += 1;
      store.updatedAt = new Date().toISOString();
      return { data: store, result: undefined };
    });
  }

  async resetProvider(
    provider: ProviderName,
    profile: string = 'default',
  ): Promise<ProviderQuotaState> {
    return updateJsonFile(this.filePath, createDefaultStore, (raw) => {
      const store = normalizeStore(raw);
      const map = ensureProfileMap(store, profile);
      const existing = map[provider];
      map[provider] = {
        ...existing,
        status: 'available',
        exhaustedAt: undefined,
        cooldownUntil: undefined,
        lastError: undefined,
        consecutiveFailures: 0,
      };
      store.updatedAt = new Date().toISOString();
      return { data: store, result: map[provider] };
    });
  }

  async getSummary(
    nowMs: number = Date.now(),
    profile: string = 'default',
  ): Promise<Record<ProviderName, ProviderQuotaState & { inCooldown: boolean }>> {
    const store = await this.load();
    const map = ensureProfileMap(store, profile);
    return {
      gemini: {
        ...map.gemini,
        inCooldown: this.isInCooldown(map.gemini, nowMs),
      },
      aistudio: {
        ...map.aistudio,
        inCooldown: this.isInCooldown(map.aistudio, nowMs),
      },
    };
  }

  async renameProfile(oldName: string, newName: string): Promise<void> {
    const from = oldName.trim().toLowerCase();
    const to = newName.trim().toLowerCase();
    if (from === to) return;

    await updateJsonFile(this.filePath, createDefaultStore, (raw) => {
      const store = normalizeStore(raw);
      if (store.profiles && store.profiles[from] && !store.profiles[to]) {
        store.profiles[to] = store.profiles[from]!;
        delete store.profiles[from];
        store.updatedAt = new Date().toISOString();
      }
      return { data: store, result: undefined };
    });
  }

  async getProfileSummaries(
    profileNames: string[],
    nowMs: number = Date.now(),
  ): Promise<Record<string, Record<ProviderName, ProviderQuotaState & { inCooldown: boolean }>>> {
    const store = await this.load();
    const result: Record<
      string,
      Record<ProviderName, ProviderQuotaState & { inCooldown: boolean }>
    > = {};
    for (const name of profileNames) {
      const map = ensureProfileMap(store, name);
      result[name] = {
        gemini: {
          ...map.gemini,
          inCooldown: this.isInCooldown(map.gemini, nowMs),
        },
        aistudio: {
          ...map.aistudio,
          inCooldown: this.isInCooldown(map.aistudio, nowMs),
        },
      };
    }
    return result;
  }
}
