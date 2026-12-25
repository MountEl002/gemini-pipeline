import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Locator, Page } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deriveSuggestedUpdates } from '../src/browser/dom-inspector.js';
import { SelectorResolver } from '../src/browser/selector-resolver.js';
import { matchQuotaPattern } from '../src/providers/base-provider.js';
import { SelectorStore } from '../src/state/selector-store.js';
import { SelectorNotFoundError } from '../src/types.js';

function createMockPage(
  matchingSelectors: Record<string, { count: number; visible: boolean }>,
  evaluateResult?: unknown,
): Page {
  return {
    url: () => 'https://gemini.google.com/app',
    title: async () => 'Gemini',
    locator: (sel: string) => {
      const entry = matchingSelectors[sel] ?? { count: 0, visible: false };
      const loc = {
        count: async () => entry.count,
        first: () => loc,
        nth: () => loc,
        isVisible: async () => entry.visible,
      } as unknown as Locator;
      return loc;
    },
    evaluate: async () =>
      evaluateResult ?? {
        inputs: [],
        buttons: [],
        responses: [],
        banners: [],
      },
  } as unknown as Page;
}

describe('SelectorResolver & DOM Heuristics', () => {
  let tmpDir: string;
  let store: SelectorStore;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gemini-pipeline-sel-'));
    store = new SelectorStore(path.join(tmpDir, 'selectors.json'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('resolves via Tier 1 ranked fallback chain, skipping hidden elements', async () => {
    await store.updateSelectors(
      'gemini',
      { promptInput: ['div.hidden-box', 'div.visible-box'] },
      { merge: false },
    );

    const page = createMockPage({
      'div.hidden-box': { count: 1, visible: false },
      'div.visible-box': { count: 1, visible: true },
    });

    const resolver = new SelectorResolver(store);
    const resolved = await resolver.resolve(page, 'gemini', 'promptInput');
    expect(resolved.selector).toBe('div.visible-box');
    expect(resolved.healed).toBe(false);
  });

  it('self-heals via Tier 2 live DOM discovery and persists to selectors.json', async () => {
    await store.updateSelectors('gemini', { promptInput: ['div.broken-old'] }, { merge: false });

    const page = createMockPage(
      {
        'textarea[aria-label="Ask Gemini"]': { count: 1, visible: true },
      },
      {
        inputs: [
          {
            tag: 'textarea',
            ariaLabel: 'Ask Gemini',
            visible: true,
            suggestedSelector: 'textarea[aria-label="Ask Gemini"]',
          },
        ],
        buttons: [],
        responses: [],
        banners: [],
      },
    );

    const resolver = new SelectorResolver(store);
    const resolved = await resolver.resolve(page, 'gemini', 'promptInput');
    expect(resolved.healed).toBe(true);
    expect(resolved.selector).toBe('textarea[aria-label="Ask Gemini"]');

    // Persisted at the front of the chain
    const entry = await store.getProviderEntry('gemini');
    expect(entry.source).toBe('self-healed');
    expect(entry.selectors.promptInput[0]).toBe('textarea[aria-label="Ask Gemini"]');
  });

  it('throws SelectorNotFoundError when both Tier 1 and Tier 2 fail', async () => {
    await store.updateSelectors('gemini', { promptInput: ['div.broken'] }, { merge: false });
    const page = createMockPage({});
    const resolver = new SelectorResolver(store);

    await expect(resolver.resolve(page, 'gemini', 'promptInput')).rejects.toThrow(
      SelectorNotFoundError,
    );
  });

  it('deriveSuggestedUpdates suggests selectors for missing roles only', () => {
    const suggestions = deriveSuggestedUpdates(
      [
        {
          role: 'promptInput',
          configured: ['div.old'],
          matchedSelector: null,
          matchCount: 0,
          status: 'missing',
        },
        {
          role: 'sendButton',
          configured: ['button.send'],
          matchedSelector: 'button.send',
          matchCount: 1,
          status: 'ok',
        },
      ],
      {
        inputs: [
          {
            tag: 'div',
            contentEditable: true,
            ariaLabel: 'Enter a prompt here',
            visible: true,
            suggestedSelector: 'div[aria-label="Enter a prompt here"]',
          },
        ],
        buttons: [
          {
            tag: 'button',
            ariaLabel: 'Send message',
            visible: true,
            suggestedSelector: 'button[aria-label="Send message"]',
          },
        ],
        responses: [],
        banners: [],
      },
    );

    expect(suggestions.promptInput).toEqual(['div[aria-label="Enter a prompt here"]']);
    expect(suggestions.sendButton).toBeUndefined();
  });

  it('matchQuotaPattern detects quota/rate limit text accurately', () => {
    expect(matchQuotaPattern('You have reached your limit for Gemini 2.5 Pro.')).not.toBeNull();
    expect(matchQuotaPattern('Error 429: Resource exhausted')).not.toBeNull();
    expect(matchQuotaPattern('Too many requests. Please try again in 30 minutes.')).not.toBeNull();
    expect(matchQuotaPattern('Here is your refactored TypeScript module.')).toBeNull();
  });

  it('self-heals via Tier 2 even when a stale configured selector matches a hidden element', async () => {
    await store.updateSelectors('gemini', { promptInput: ['div.hidden-stale'] }, { merge: false });

    const page = createMockPage(
      {
        'div.hidden-stale': { count: 1, visible: false },
        'textarea[data-testid="prompt-box"]': { count: 1, visible: true },
      },
      {
        inputs: [
          {
            tag: 'textarea',
            testId: 'prompt-box',
            ariaLabel: 'Ask Gemini',
            visible: true,
            suggestedSelector: 'textarea[data-testid="prompt-box"]',
          },
        ],
        buttons: [],
        responses: [],
        banners: [],
      },
    );

    const resolver = new SelectorResolver(store);
    const resolved = await resolver.resolve(page, 'gemini', 'promptInput', {
      requireVisible: true,
      allowSelfHeal: true,
    });
    expect(resolved.healed).toBe(true);
    expect(resolved.selector).toBe('textarea[data-testid="prompt-box"]');
  });

  it('polls until timeoutMs when element appears asynchronously', async () => {
    await store.updateSelectors('gemini', { promptInput: ['div.async-box'] }, { merge: false });
    let checks = 0;

    const page = {
      url: () => 'https://gemini.google.com/app',
      title: async () => 'Gemini',
      locator: (sel: string) => {
        const loc = {
          count: async () => {
            if (sel === 'div.async-box') {
              checks += 1;
              return checks >= 2 ? 1 : 0;
            }
            return 0;
          },
          first: () => loc,
          nth: () => loc,
          isVisible: async () => true,
        } as unknown as Locator;
        return loc;
      },
      evaluate: async () => ({ inputs: [], buttons: [], responses: [], banners: [] }),
    } as unknown as Page;

    const resolver = new SelectorResolver(store);
    const resolved = await resolver.resolve(page, 'gemini', 'promptInput', {
      timeoutMs: 1000,
      allowSelfHeal: false,
    });
    expect(resolved.selector).toBe('div.async-box');
    expect(checks).toBeGreaterThanOrEqual(2);
  });

  it('deriveSuggestedUpdates suggests stopButton and quotaBanner when missing', () => {
    const suggestions = deriveSuggestedUpdates(
      [
        {
          role: 'stopButton',
          configured: ['button.old-stop'],
          matchedSelector: null,
          matchCount: 0,
          status: 'missing',
        },
        {
          role: 'quotaBanner',
          configured: ['.old-alert'],
          matchedSelector: null,
          matchCount: 0,
          status: 'missing',
        },
      ],
      {
        inputs: [],
        buttons: [
          {
            tag: 'button',
            ariaLabel: 'Stop generating',
            visible: true,
            suggestedSelector: 'button[aria-label="Stop generating"]',
          },
        ],
        responses: [],
        banners: [
          {
            tag: 'div',
            role: 'alert',
            visible: true,
            suggestedSelector: 'div[role="alert"]',
          },
        ],
      },
    );

    expect(suggestions.stopButton).toEqual(['button[aria-label="Stop generating"]']);
    expect(suggestions.quotaBanner).toEqual(['div[role="alert"]']);
  });

  it('deriveSuggestedUpdates does NOT match "Share prompt" as modelSelector (word-boundary fix)', () => {
    const suggestions = deriveSuggestedUpdates(
      [
        {
          role: 'modelSelector',
          configured: ['ms-model-selector button'],
          matchedSelector: null,
          matchCount: 0,
          status: 'missing',
        },
      ],
      {
        inputs: [],
        buttons: [
          {
            tag: 'button',
            ariaLabel: 'Share prompt',
            text: 'share',
            visible: true,
            suggestedSelector: 'button[aria-label="Share prompt"]',
          },
          {
            tag: 'button',
            ariaLabel: 'Selected model: Gemini Neon',
            text: 'Gemini Neon',
            visible: true,
            suggestedSelector: 'button[aria-label="Selected model: Gemini Neon"]',
          },
        ],
        responses: [],
        banners: [],
      },
      undefined,
      'aistudio',
    );

    expect(suggestions.modelSelector).toEqual(['button[aria-label="Selected model: Gemini Neon"]']);
  });
});
