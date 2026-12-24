import type { Locator, Page } from 'playwright-core';
import type { SelectorStore } from '../state/selector-store.js';
import {
  SelectorNotFoundError,
  type ProviderName,
  type SelectorRole,
} from '../types.js';
import { inspectLiveDom } from './dom-inspector.js';

export interface ResolvedLocator {
  locator: Locator;
  selector: string;
  healed: boolean;
}

export interface ResolveOptions {
  requireVisible?: boolean;
  allowSelfHeal?: boolean;
  timeoutMs?: number;
}

/**
 * Two-tier self-healing selector resolver:
 * - Tier 1: Tries ranked fallback selectors from SelectorStore.
 * - Tier 2: If all configured selectors fail and `allowSelfHeal` is enabled, runs live DOM
 *   inspection heuristics, validates the discovered selector on the page, and persists it to
 *   `selectors.json` so subsequent calls succeed immediately in Tier 1.
 */
export class SelectorResolver {
  constructor(private readonly selectorStore: SelectorStore) {}

  async resolve(
    page: Page,
    provider: ProviderName,
    role: SelectorRole,
    options?: ResolveOptions,
  ): Promise<ResolvedLocator> {
    const requireVisible = options?.requireVisible ?? true;
    const allowSelfHeal = options?.allowSelfHeal ?? true;
    const timeoutMs = options?.timeoutMs ?? 0;
    const selectors = await this.selectorStore.getSelectors(provider);
    const chain = selectors[role];

    const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : 0;
    while (true) {
      const tier1 = await this.tryChain(page, chain, requireVisible);
      if (tier1) {
        return { ...tier1, healed: false };
      }

      if (deadline === 0 || Date.now() >= deadline) {
        break;
      }

      await new Promise((resolve) => setTimeout(resolve, Math.min(250, Math.max(25, deadline - Date.now()))));
    }

    if (allowSelfHeal) {
      const inspection = await inspectLiveDom(page, provider, selectors, { forceRoles: [role] });
      const suggested = inspection.suggestedUpdates[role] ?? [];
      if (suggested.length > 0) {
        const tier2 = await this.tryChain(page, suggested, requireVisible);
        if (tier2) {
          await this.selectorStore.prependSelector(provider, role, tier2.selector, 'self-healed');
          return { ...tier2, healed: true };
        }
      }
    }

    throw new SelectorNotFoundError(provider, role, chain);
  }

  /**
   * Collects trimmed text from all visible elements matching any selector in the role's chain.
   * Useful for scanning all active alert/snackbar banners without stopping at the first empty one.
   */
  async collectVisibleTexts(
    page: Page,
    provider: ProviderName,
    role: SelectorRole,
    maxPerSelector = 10,
  ): Promise<string[]> {
    const selectors = await this.selectorStore.getSelectors(provider);
    const chain = selectors[role];
    const texts: string[] = [];

    for (const selector of chain) {
      try {
        const locator = page.locator(selector);
        const count = await locator.count();
        const limit = Math.min(count, maxPerSelector);
        for (let i = 0; i < limit; i++) {
          const item = locator.nth(i);
          if (await item.isVisible().catch(() => false)) {
            const text = (await item.innerText().catch(() => '')).trim();
            if (text) {
              texts.push(text);
            }
          }
        }
      } catch {
        // Ignore invalid selector or detached frame
      }
    }

    return texts;
  }

  /**
   * Like `resolve`, but returns null instead of throwing when the element is optional
   * (e.g., stopButton, quotaBanner, modelSelector).
   */
  async tryResolve(
    page: Page,
    provider: ProviderName,
    role: SelectorRole,
    options?: ResolveOptions,
  ): Promise<ResolvedLocator | null> {
    try {
      return await this.resolve(page, provider, role, options);
    } catch (err) {
      if (err instanceof SelectorNotFoundError) {
        return null;
      }
      throw err;
    }
  }

  private async tryChain(
    page: Page,
    chain: string[],
    requireVisible: boolean,
  ): Promise<{ locator: Locator; selector: string } | null> {
    for (const selector of chain) {
      try {
        const locator = page.locator(selector);
        const count = await locator.count();
        if (count === 0) continue;

        if (!requireVisible) {
          return { locator: locator.first(), selector };
        }

        // Prefer the first visible matching element (useful when hidden clones exist)
        const checkLimit = Math.min(count, 5);
        for (let i = 0; i < checkLimit; i++) {
          const candidate = locator.nth(i);
          if (await candidate.isVisible().catch(() => false)) {
            return { locator: candidate, selector };
          }
        }
      } catch {
        // Invalid selector or detached frame; try next selector in chain
      }
    }
    return null;
  }
}
