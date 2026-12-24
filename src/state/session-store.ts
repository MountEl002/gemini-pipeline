import crypto from 'node:crypto';
import { readJsonFile, updateJsonFile } from './json-store.js';
import type { ProviderName, SessionRecord, SessionStoreData } from '../types.js';

function createDefaultStore(): SessionStoreData {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    sessions: [],
  };
}

function normalizeStore(data: SessionStoreData): SessionStoreData {
  if (!Array.isArray(data.sessions)) {
    return createDefaultStore();
  }
  return data;
}

export class SessionStore {
  constructor(private readonly filePath: string) {}

  async load(): Promise<SessionStoreData> {
    const data = await readJsonFile<SessionStoreData>(this.filePath, createDefaultStore);
    return normalizeStore(data);
  }

  async createSession(params: {
    profile?: string;
    provider: ProviderName;
    url: string;
    model?: string;
    label?: string;
    id?: string;
  }): Promise<SessionRecord> {
    return updateJsonFile(this.filePath, createDefaultStore, (raw) => {
      const store = normalizeStore(raw);
      const now = new Date().toISOString();
      const id = params.id ?? `${params.provider}-${crypto.randomBytes(4).toString('hex')}`;

      const record: SessionRecord = {
        id,
        profile: params.profile ?? 'default',
        provider: params.provider,
        model: params.model,
        url: params.url,
        label: params.label,
        createdAt: now,
        lastUsedAt: now,
        messageCount: 1,
        closed: false,
      };

      store.sessions.push(record);
      store.updatedAt = now;
      return { data: store, result: record };
    });
  }

  async getSession(id: string): Promise<SessionRecord | undefined> {
    const store = await this.load();
    return store.sessions.find((s) => s.id === id);
  }

  async touchSession(
    id: string,
    updates?: { url?: string; model?: string; label?: string; incrementMessages?: boolean },
  ): Promise<SessionRecord | undefined> {
    return updateJsonFile(this.filePath, createDefaultStore, (raw) => {
      const store = normalizeStore(raw);
      const record = store.sessions.find((s) => s.id === id);
      if (!record) {
        return { data: store, result: undefined };
      }

      const now = new Date().toISOString();
      record.lastUsedAt = now;
      if (updates?.url) record.url = updates.url;
      if (updates?.model) record.model = updates.model;
      if (updates?.label) record.label = updates.label;
      if (updates?.incrementMessages !== false) {
        record.messageCount += 1;
      }

      store.updatedAt = now;
      return { data: store, result: record };
    });
  }

  async closeSession(id: string): Promise<SessionRecord | undefined> {
    return updateJsonFile(this.filePath, createDefaultStore, (raw) => {
      const store = normalizeStore(raw);
      const record = store.sessions.find((s) => s.id === id);
      if (!record) {
        return { data: store, result: undefined };
      }

      const now = new Date().toISOString();
      record.closed = true;
      record.lastUsedAt = now;
      store.updatedAt = now;
      return { data: store, result: record };
    });
  }

  async renameProfile(oldName: string, newName: string): Promise<void> {
    const from = oldName.trim().toLowerCase();
    const to = newName.trim().toLowerCase();
    if (from === to) return;

    await updateJsonFile(this.filePath, createDefaultStore, (raw) => {
      const store = normalizeStore(raw);
      let changed = false;
      for (const s of store.sessions) {
        if ((s.profile ?? 'default') === from) {
          s.profile = to;
          changed = true;
        }
      }
      if (changed) {
        store.updatedAt = new Date().toISOString();
      }
      return { data: store, result: undefined };
    });
  }

  async listSessions(filter?: {
    profile?: string;
    provider?: ProviderName;
    includeClosed?: boolean;
  }): Promise<SessionRecord[]> {
    const store = await this.load();
    return store.sessions
      .filter((s) => {
        if (!filter?.includeClosed && s.closed) return false;
        if (filter?.provider && s.provider !== filter.provider) return false;
        if (filter?.profile && (s.profile ?? 'default') !== filter.profile) return false;
        return true;
      })
      .sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
  }
}
