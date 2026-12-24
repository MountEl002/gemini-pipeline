import fs from 'node:fs/promises';
import { cloneDefaultSelectors } from '../config/default-selectors.js';
import {
  SELECTOR_ROLES,
  type ProviderName,
  type ProviderSelectorEntry,
  type ProviderSelectors,
  type SelectorRole,
  type SelectorStoreData,
} from '../types.js';
import { readJsonFile, updateJsonFile } from './json-store.js';

function createDefaultStore(): SelectorStoreData {
  const now = new Date().toISOString();
  return {
    version: 1,
    updatedAt: now,
    providers: {
      gemini: {
        selectors: cloneDefaultSelectors('gemini'),
        updatedAt: now,
        source: 'default',
      },
      aistudio: {
        selectors: cloneDefaultSelectors('aistudio'),
        updatedAt: now,
        source: 'default',
      },
    },
  };
}

function normalizeProviderSelectors(
  provider: ProviderName,
  partial?: Partial<ProviderSelectors>,
): ProviderSelectors {
  const defaults = cloneDefaultSelectors(provider);
  const normalized = { ...defaults };

  if (partial) {
    for (const role of SELECTOR_ROLES) {
      const candidate = partial[role];
      if (Array.isArray(candidate) && candidate.length > 0) {
        normalized[role] = Array.from(
          new Set(
            candidate
              .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
              .map((s) => s.trim()),
          ),
        );
        if (normalized[role].length === 0) {
          normalized[role] = defaults[role];
        }
      } else {
        normalized[role] = defaults[role];
      }
    }
  }

  return normalized;
}

function normalizeStore(raw: SelectorStoreData): SelectorStoreData {
  const defaults = createDefaultStore();
  return {
    version: typeof raw.version === 'number' ? raw.version : 1,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : defaults.updatedAt,
    providers: {
      gemini: {
        selectors: normalizeProviderSelectors('gemini', raw.providers?.gemini?.selectors),
        updatedAt: raw.providers?.gemini?.updatedAt ?? defaults.updatedAt,
        source: raw.providers?.gemini?.source ?? 'default',
      },
      aistudio: {
        selectors: normalizeProviderSelectors('aistudio', raw.providers?.aistudio?.selectors),
        updatedAt: raw.providers?.aistudio?.updatedAt ?? defaults.updatedAt,
        source: raw.providers?.aistudio?.source ?? 'default',
      },
    },
  };
}

export class SelectorStore {
  private cache: { mtimeMs: number; size: number; data: SelectorStoreData } | null = null;

  constructor(private readonly filePath: string) {}

  async load(): Promise<SelectorStoreData> {
    try {
      const stat = await fs.stat(this.filePath);
      if (this.cache && this.cache.mtimeMs === stat.mtimeMs && this.cache.size === stat.size) {
        return this.cache.data;
      }
      const raw = await readJsonFile<SelectorStoreData>(this.filePath, createDefaultStore);
      const normalized = normalizeStore(raw);
      this.cache = { mtimeMs: stat.mtimeMs, size: stat.size, data: normalized };
      return normalized;
    } catch {
      const raw = await readJsonFile<SelectorStoreData>(this.filePath, createDefaultStore);
      const normalized = normalizeStore(raw);
      this.cache = null;
      return normalized;
    }
  }

  async getProviderEntry(provider: ProviderName): Promise<ProviderSelectorEntry> {
    const store = await this.load();
    return store.providers[provider];
  }

  async getSelectors(provider: ProviderName): Promise<ProviderSelectors> {
    const entry = await this.getProviderEntry(provider);
    return entry.selectors;
  }

  /**
   * Prepends a newly discovered selector to the front of a role's fallback chain
   * (deduplicating existing occurrences) and marks the provider as self-healed.
   */
  async prependSelector(
    provider: ProviderName,
    role: SelectorRole,
    selector: string,
    source: 'self-healed' | 'manual' = 'self-healed',
  ): Promise<ProviderSelectorEntry> {
    const trimmed = selector.trim();
    if (!trimmed) {
      throw new Error('Selector must not be empty');
    }

    const entry = await updateJsonFile(this.filePath, createDefaultStore, (raw) => {
      const store = normalizeStore(raw);
      const now = new Date().toISOString();
      const current = store.providers[provider].selectors[role];
      const next = [trimmed, ...current.filter((s) => s !== trimmed)];
      store.providers[provider].selectors[role] = next;
      store.providers[provider].updatedAt = now;
      store.providers[provider].source = source;
      store.updatedAt = now;

      return { data: store, result: store.providers[provider] };
    });
    this.cache = null;
    return entry;
  }

  /**
   * Updates one or more selector roles for a provider.
   * Rejects unknown role keys with an informative error.
   * When `merge` is true (default), new selectors are prepended ahead of existing fallbacks.
   * When `merge` is false, the role's selector array is replaced directly.
   */
  async updateSelectors(
    provider: ProviderName,
    updates: Partial<Record<SelectorRole, string[]>>,
    options?: { source?: 'self-healed' | 'manual'; merge?: boolean },
  ): Promise<ProviderSelectorEntry> {
    const unknownRoles = Object.keys(updates).filter(
      (roleKey) => !SELECTOR_ROLES.includes(roleKey as SelectorRole),
    );
    if (unknownRoles.length > 0) {
      throw new Error(
        `Unknown selector role(s): ${unknownRoles.join(', ')}. Valid roles are: ${SELECTOR_ROLES.join(', ')}.`,
      );
    }

    const entry = await updateJsonFile(this.filePath, createDefaultStore, (raw) => {
      const store = normalizeStore(raw);
      const entry = store.providers[provider];
      const merge = options?.merge ?? true;

      for (const [roleKey, list] of Object.entries(updates)) {
        if (!Array.isArray(list)) {
          continue;
        }
        const role = roleKey as SelectorRole;
        const cleaned = Array.from(
          new Set(
            list
              .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
              .map((s) => s.trim()),
          ),
        );

        if (cleaned.length === 0) continue;

        if (merge) {
          const existing = entry.selectors[role];
          const merged = [...cleaned, ...existing.filter((s) => !cleaned.includes(s))];
          entry.selectors[role] = merged;
        } else {
          entry.selectors[role] = cleaned;
        }
      }

      const now = new Date().toISOString();
      entry.updatedAt = now;
      entry.source = options?.source ?? 'manual';
      store.updatedAt = now;

      return { data: store, result: entry };
    });
    this.cache = null;
    return entry;
  }

  async resetProvider(provider: ProviderName): Promise<ProviderSelectorEntry> {
    const entry = await updateJsonFile(this.filePath, createDefaultStore, (raw) => {
      const store = normalizeStore(raw);
      const now = new Date().toISOString();
      store.providers[provider] = {
        selectors: cloneDefaultSelectors(provider),
        updatedAt: now,
        source: 'default',
      };
      store.updatedAt = now;
      return { data: store, result: store.providers[provider] };
    });
    this.cache = null;
    return entry;
  }
}
