import path from 'node:path';
import { DEFAULT_CDP_PORT } from '../config/paths.js';
import type { ProfileRecord, ProfileStoreData } from '../types.js';
import { readJsonFile, updateJsonFile } from './json-store.js';

const PROFILE_NAME_REGEX = /^[a-z0-9][a-z0-9_-]{0,31}$/i;

export class ProfileStore {
  constructor(
    private readonly filePath: string,
    private readonly defaultProfileDir: string,
    private readonly profilesBaseDir: string,
    private readonly defaultPort: number = DEFAULT_CDP_PORT,
  ) {}

  private createDefaultProfile(): ProfileRecord {
    return {
      name: 'default',
      port: this.defaultPort,
      userDataDir: this.defaultProfileDir,
      label: 'Default profile',
      enabled: true,
      createdAt: new Date().toISOString(),
    };
  }

  private createDefaultStore(): ProfileStoreData {
    return {
      version: 1,
      updatedAt: new Date().toISOString(),
      profiles: [this.createDefaultProfile()],
    };
  }

  private normalizeStore(data: ProfileStoreData): ProfileStoreData {
    if (!Array.isArray(data.profiles) || data.profiles.length === 0) {
      return this.createDefaultStore();
    }
    const hasDefault = data.profiles.some((p) => p.name === 'default');
    if (!hasDefault) {
      return {
        ...data,
        profiles: [this.createDefaultProfile(), ...data.profiles],
      };
    }
    return data;
  }

  async load(): Promise<ProfileStoreData> {
    const raw = await readJsonFile<ProfileStoreData>(this.filePath, () =>
      this.createDefaultStore(),
    );
    return this.normalizeStore(raw);
  }

  async listProfiles(options?: { includeDisabled?: boolean }): Promise<ProfileRecord[]> {
    const store = await this.load();
    return store.profiles.filter((p) => options?.includeDisabled || p.enabled);
  }

  async getProfile(name: string): Promise<ProfileRecord | undefined> {
    const normalized = name.trim().toLowerCase();
    const store = await this.load();
    return store.profiles.find((p) => p.name === normalized);
  }

  async addProfile(params: {
    name: string;
    port?: number;
    label?: string;
    userDataDir?: string;
  }): Promise<ProfileRecord> {
    const normalized = params.name.trim().toLowerCase();
    if (!PROFILE_NAME_REGEX.test(normalized)) {
      throw new Error(
        `Invalid profile name '${params.name}'. Use 1-32 letters, numbers, hyphens, or underscores starting with a letter or number.`,
      );
    }

    if (params.port !== undefined) {
      if (!Number.isInteger(params.port) || params.port < 1 || params.port > 65535) {
        throw new Error(`Invalid port: ${params.port}. Must be an integer between 1 and 65535.`);
      }
    }

    return updateJsonFile(
      this.filePath,
      () => this.createDefaultStore(),
      (raw) => {
        const store = this.normalizeStore(raw);

        if (store.profiles.some((p) => p.name === normalized)) {
          throw new Error(`Profile '${normalized}' already exists.`);
        }

        const usedPorts = new Set(store.profiles.map((p) => p.port));
        let port = params.port;
        if (port !== undefined) {
          if (usedPorts.has(port)) {
            throw new Error(`Port ${port} is already assigned to another profile.`);
          }
        } else {
          let candidate = this.defaultPort + 1;
          while (usedPorts.has(candidate) && candidate <= 65535) {
            candidate += 1;
          }
          if (candidate > 65535) {
            throw new Error('Could not find an available CDP port to assign.');
          }
          port = candidate;
        }

        const record: ProfileRecord = {
          name: normalized,
          port,
          userDataDir: params.userDataDir ?? path.join(this.profilesBaseDir, normalized),
          label: params.label?.trim() || undefined,
          enabled: true,
          createdAt: new Date().toISOString(),
        };

        store.profiles.push(record);
        store.updatedAt = new Date().toISOString();
        return { data: store, result: record };
      },
    );
  }

  async removeProfile(name: string): Promise<ProfileRecord> {
    const normalized = name.trim().toLowerCase();
    if (normalized === 'default') {
      throw new Error("Cannot remove the 'default' profile.");
    }

    return updateJsonFile(
      this.filePath,
      () => this.createDefaultStore(),
      (raw) => {
        const store = this.normalizeStore(raw);
        const idx = store.profiles.findIndex((p) => p.name === normalized);
        if (idx === -1) {
          throw new Error(`Profile '${normalized}' not found.`);
        }
        const [removed] = store.profiles.splice(idx, 1);
        store.updatedAt = new Date().toISOString();
        return { data: store, result: removed! };
      },
    );
  }

  async renameProfile(oldName: string, newName: string): Promise<ProfileRecord> {
    const normalizedOld = oldName.trim().toLowerCase();
    const normalizedNew = newName.trim().toLowerCase();

    if (normalizedOld === 'default') {
      throw new Error("Cannot rename the 'default' profile.");
    }
    if (!PROFILE_NAME_REGEX.test(normalizedNew)) {
      throw new Error(
        `Invalid profile name '${newName}'. Use 1-32 letters, numbers, hyphens, or underscores starting with a letter or number.`,
      );
    }
    if (normalizedOld === normalizedNew) {
      const existing = await this.getProfile(normalizedOld);
      if (!existing) {
        throw new Error(`Profile '${normalizedOld}' not found.`);
      }
      return existing;
    }

    return updateJsonFile(
      this.filePath,
      () => this.createDefaultStore(),
      (raw) => {
        const store = this.normalizeStore(raw);
        const profile = store.profiles.find((p) => p.name === normalizedOld);
        if (!profile) {
          throw new Error(`Profile '${normalizedOld}' not found.`);
        }
        if (store.profiles.some((p) => p.name === normalizedNew)) {
          throw new Error(`Profile '${normalizedNew}' already exists.`);
        }

        // Keep userDataDir untouched so signed-in Chrome cookies & running instances stay intact
        profile.name = normalizedNew;
        store.updatedAt = new Date().toISOString();
        return { data: store, result: profile };
      },
    );
  }

  async updateProfile(
    name: string,
    updates: { label?: string; enabled?: boolean },
  ): Promise<ProfileRecord> {
    const normalized = name.trim().toLowerCase();
    return updateJsonFile(
      this.filePath,
      () => this.createDefaultStore(),
      (raw) => {
        const store = this.normalizeStore(raw);
        const profile = store.profiles.find((p) => p.name === normalized);
        if (!profile) {
          throw new Error(`Profile '${normalized}' not found.`);
        }
        if (updates.label !== undefined) {
          profile.label = updates.label.trim() || undefined;
        }
        if (updates.enabled !== undefined) {
          profile.enabled = updates.enabled;
        }
        store.updatedAt = new Date().toISOString();
        return { data: store, result: profile };
      },
    );
  }

  async setEnabled(name: string, enabled: boolean): Promise<ProfileRecord> {
    return this.updateProfile(name, { enabled });
  }
}
