import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Locator, Page } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeUrlPath, type CdpClient } from '../src/browser/cdp-client.js';
import { SelectorResolver } from '../src/browser/selector-resolver.js';
import { AiStudioProvider, isAiStudioNewChatUrl } from '../src/providers/aistudio-provider.js';
import {
  htmlToMarkdown,
  isProviderErrorReply,
  isThinkingPlaceholder,
} from '../src/providers/base-provider.js';
import { GeminiWebProvider } from '../src/providers/gemini-provider.js';
import { SelectorStore } from '../src/state/selector-store.js';
import {
  AuthRequiredError,
  CaptchaRequiredError,
  ProviderTransientError,
  QuotaExhaustedError,
  type GeminiMode,
  type SelectorRole,
} from '../src/types.js';

interface MockElement {
  visible: boolean;
  text: string;
  ariaLabel?: string;
  ariaPressed?: string;
  ariaSelected?: string;
  ariaDisabled?: string;
  locked?: boolean;
  tagName?: string;
  disabled?: boolean;
  onClick?: () => void;
  onFill?: (value: string) => void;
}

interface MockPageOptions {
  url?: string | (() => string);
  title?: string | (() => Promise<string>);
  evaluateResult?: unknown;
}

function createInteractiveMockPage(
  elementsBySelector: Record<string, MockElement[]>,
  evaluateResultOrOpts?: unknown,
): Page {
  const isOpts =
    evaluateResultOrOpts !== null &&
    typeof evaluateResultOrOpts === 'object' &&
    ('url' in evaluateResultOrOpts ||
      'title' in evaluateResultOrOpts ||
      'evaluateResult' in evaluateResultOrOpts);
  const opts: MockPageOptions = isOpts
    ? (evaluateResultOrOpts as MockPageOptions)
    : { evaluateResult: evaluateResultOrOpts };

  const getUrl =
    typeof opts.url === 'function'
      ? opts.url
      : () => opts.url ?? 'https://gemini.google.com/app/chat-123';
  const getTitle =
    typeof opts.title === 'function' ? opts.title : async () => opts.title ?? 'Gemini';

  return {
    url: getUrl,
    title: getTitle,
    waitForTimeout: vi.fn(async () => {}),
    keyboard: {
      press: vi.fn(async () => {}),
    },
    locator: (sel: string) => {
      const items = elementsBySelector[sel] ?? [];
      const makeItemLocator = (idx: number): Locator => {
        const el = items[idx];
        return {
          count: async () => (el ? 1 : 0),
          isVisible: async () => el?.visible ?? false,
          isDisabled: async () => el?.disabled ?? false,
          innerText: async () => el?.text ?? '',
          getAttribute: async (attr: string) => {
            if (attr === 'aria-label') return el?.ariaLabel ?? null;
            if (attr === 'aria-pressed') return el?.ariaPressed ?? null;
            if (attr === 'aria-selected') return el?.ariaSelected ?? null;
            if (attr === 'aria-disabled') return el?.ariaDisabled ?? null;
            return null;
          },
          locator: (nestedSel: string) => {
            const isLockQuery = nestedSel.includes('lock');
            const lockVisible = isLockQuery && Boolean(el?.locked);
            const nestedItem = {
              count: async () => (lockVisible ? 1 : 0),
              isVisible: async () => lockVisible,
              first: () => nestedItem,
              nth: () => nestedItem,
            } as unknown as Locator;
            return nestedItem;
          },
          click: async () => {
            el?.onClick?.();
          },
          fill: async (value: string) => {
            el?.onFill?.(value);
          },
          evaluate: async () => el?.tagName ?? 'textarea',
          first: () => makeItemLocator(0),
          nth: (n: number) => makeItemLocator(n),
        } as unknown as Locator;
      };

      return {
        count: async () => items.length,
        first: () => makeItemLocator(0),
        nth: (n: number) => makeItemLocator(n),
        isVisible: async () => items[0]?.visible ?? false,
        innerText: async () => items[0]?.text ?? '',
      } as unknown as Locator;
    },
    evaluate: async () =>
      opts.evaluateResult ?? {
        inputs: [],
        buttons: [],
        responses: [],
        banners: [],
      },
  } as unknown as Page;
}

class TestableGeminiProvider extends GeminiWebProvider {
  public testModelNameMatches(candidate: string, requested: string): boolean {
    return this.modelNameMatches(candidate, requested);
  }

  public async testAssertNoQuotaBanner(page: Page): Promise<void> {
    return this.assertNoQuotaBanner(page);
  }

  public async testTrySelectModel(
    page: Page,
    requestedModel: string,
    healedSelectors: Array<{ role: SelectorRole; selector: string }>,
  ): Promise<{ selected?: string; warning?: string }> {
    return this.trySelectModel(page, requestedModel, healedSelectors);
  }

  public async testWaitForResponse(
    page: Page,
    before: { count: number; text: string },
    timeoutMs: number,
    healedSelectors: Array<{ role: SelectorRole; selector: string }>,
  ): Promise<string> {
    return this.waitForResponse(page, before, timeoutMs, healedSelectors);
  }

  public async testAssertNoAuthOrCaptcha(page: Page): Promise<void> {
    return this.assertNoAuthOrCaptcha(page);
  }

  public async testWaitForPromptInput(page: Page, timeoutMs: number) {
    return this.waitForPromptInput(page, timeoutMs);
  }

  public async testTrySelectMode(
    page: Page,
    mode: GeminiMode,
    healedSelectors: Array<{ role: SelectorRole; selector: string }>,
  ): Promise<GeminiMode | undefined> {
    return this.trySelectMode(page, mode, healedSelectors);
  }
}

class TestableAiStudioProvider extends AiStudioProvider {
  public async testTrySelectModel(
    page: Page,
    requestedModel: string,
    healedSelectors: Array<{ role: SelectorRole; selector: string }>,
  ): Promise<{ selected?: string; warning?: string }> {
    return this.trySelectModel(page, requestedModel, healedSelectors);
  }
}

describe('BaseWebProvider & CdpClient helpers', () => {
  let tmpDir: string;
  let store: SelectorStore;
  let provider: TestableGeminiProvider;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gemini-pipeline-prov-'));
    store = new SelectorStore(path.join(tmpDir, 'selectors.json'));
    const resolver = new SelectorResolver(store);
    const mockCdp = {} as CdpClient;
    provider = new TestableGeminiProvider(mockCdp, resolver);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('modelNameMatches uses word boundaries so "Pro" does not false-match "Prompt settings"', () => {
    expect(provider.testModelNameMatches('Prompt settings', 'Pro')).toBe(false);
    expect(provider.testModelNameMatches('User profile', 'Pro')).toBe(false);
    expect(provider.testModelNameMatches('Gemini 2.5 Pro\nBest for complex tasks', 'Pro')).toBe(true);
    expect(provider.testModelNameMatches('Gemini 2.5 Pro Experimental', 'gemini-2.5-pro')).toBe(true);
    expect(provider.testModelNameMatches('2.5 Flash', '2.5 Flash')).toBe(true);
    expect(provider.testModelNameMatches('', 'Pro')).toBe(false);
  });

  it('assertNoQuotaBanner scans ALL visible alert banners, not just the first one', async () => {
    await store.updateSelectors('gemini', { quotaBanner: ['[role="alert"]'] }, { merge: false });

    const page = createInteractiveMockPage({
      '[role="alert"]': [
        { visible: true, text: 'Draft saved' },
        { visible: true, text: 'You have reached your limit for Gemini 2.5 Pro.' },
      ],
    });

    await expect(provider.testAssertNoQuotaBanner(page)).rejects.toThrow(QuotaExhaustedError);
  });

  it('trySelectModel checks aria-label when picker innerText is empty and picks exact model option', async () => {
    await store.updateSelectors(
      'gemini',
      {
        modelSelector: ['button.model-picker'],
        modelOption: ['button[role="menuitem"]'],
      },
      { merge: false },
    );

    // Case 1: Already selected via aria-label
    const alreadySelectedPage = createInteractiveMockPage({
      'button.model-picker': [{ visible: true, text: '', ariaLabel: 'Gemini 2.5 Pro' }],
    });
    const already = await provider.testTrySelectModel(alreadySelectedPage, '2.5 Pro', []);
    expect(already.selected).toBe('Gemini 2.5 Pro');
    expect(already.warning).toBeUndefined();

    // Case 2: Must open menu and skip "Prompt settings" to click "Gemini 2.5 Pro"
    const clicked: string[] = [];
    const menuPage = createInteractiveMockPage({
      'button.model-picker': [{ visible: true, text: '2.5 Flash' }],
      'button[role="menuitem"]': [
        {
          visible: true,
          text: 'Prompt settings',
          onClick: () => clicked.push('Prompt settings'),
        },
        {
          visible: true,
          text: 'Gemini 2.5 Pro\nReasoning & coding',
          onClick: () => clicked.push('Gemini 2.5 Pro'),
        },
      ],
    });

    const selected = await provider.testTrySelectModel(menuPage, 'Pro', []);
    expect(selected.selected).toBe('Gemini 2.5 Pro');
    expect(selected.warning).toBeUndefined();
    expect(clicked).toEqual(['Gemini 2.5 Pro']);
  });

  it('waitForResponse self-heals a broken responseContainer selector after generation completes', async () => {
    await store.updateSelectors(
      'gemini',
      {
        responseContainer: ['div.broken-response-selector'],
        stopButton: ['button.stop-gen'],
        quotaBanner: ['[role="alert"]'],
      },
      { merge: false },
    );

    let pollCount = 0;
    const elements: Record<string, MockElement[]> = {
      'div.new-response-node': [{ visible: true, text: 'Recovered final answer' }],
    };

    const page = createInteractiveMockPage(elements, {
      inputs: [],
      buttons: [],
      responses: [
        {
          tag: 'div',
          className: 'new-response-node',
          visible: true,
          suggestedSelector: 'div.new-response-node',
        },
      ],
      banners: [],
    });

    // Simulate stop button visible on tick 1, gone on tick 2+
    const origLocator = page.locator.bind(page);
    page.locator = (sel: string) => {
      if (sel === 'button.stop-gen') {
        pollCount += 1;
        const active = pollCount === 1;
        const item = {
          count: async () => (active ? 1 : 0),
          isVisible: async () => active,
          first: () => item,
          nth: () => item,
        } as unknown as Locator;
        return item;
      }
      return origLocator(sel);
    };

    const healed: Array<{ role: SelectorRole; selector: string }> = [];
    const response = await provider.testWaitForResponse(page, { count: 0, text: '' }, 5000, healed);

    expect(response).toBe('Recovered final answer');
    expect(healed).toEqual([{ role: 'responseContainer', selector: 'div.new-response-node' }]);
  });

  it('normalizeUrlPath normalizes trailing slashes and ignores query/hash parameters', () => {
    expect(normalizeUrlPath('https://gemini.google.com/app/abc123/?hl=en#top')).toBe(
      'https://gemini.google.com/app/abc123',
    );
    expect(normalizeUrlPath('https://gemini.google.com/app/abc123')).toBe(
      'https://gemini.google.com/app/abc123',
    );
    expect(normalizeUrlPath('not-a-url')).toBeNull();
  });

  it('fails fast with AuthRequiredError on accounts.google.com redirect without waiting for promptInput timeout', async () => {
    const page = createInteractiveMockPage(
      {},
      {
        url: 'https://accounts.google.com/v3/signin/identifier?continue=https://gemini.google.com/app',
        title: 'Sign in - Google Accounts',
      },
    );
    const mockCdp = {
      getOrOpenPage: vi.fn(async () => page),
    } as unknown as CdpClient;
    const authProvider = new TestableGeminiProvider(mockCdp, new SelectorResolver(store));

    const err = await authProvider
      .execute({ prompt: 'Hello', newChat: true, timeoutMs: 10000 })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AuthRequiredError);
    expect((err as AuthRequiredError).provider).toBe('gemini');
    expect((err as AuthRequiredError).url).toContain('accounts.google.com');
    expect((err as AuthRequiredError).message).toMatch(/sign in.*Chrome window/i);
    expect(page.waitForTimeout).not.toHaveBeenCalled();
  });

  it('detects delayed redirect to accounts.google.com during waitForPromptInput', async () => {
    let calls = 0;
    const page = createInteractiveMockPage(
      {},
      {
        url: () => {
          calls += 1;
          return calls <= 1
            ? 'https://gemini.google.com/app'
            : 'https://accounts.google.com/ServiceLogin?service=bard';
        },
      },
    );

    await expect(provider.testWaitForPromptInput(page, 25000)).rejects.toThrow(AuthRequiredError);
    // Should abort on the 2nd iteration rather than spinning for 25s
    expect(page.waitForTimeout).toHaveBeenCalledTimes(1);
  });

  it('fails fast with CaptchaRequiredError on google.com/sorry page', async () => {
    const page = createInteractiveMockPage(
      {},
      {
        url: 'https://www.google.com/sorry/index?continue=https://gemini.google.com/app',
        title: 'Sorry...',
      },
    );
    const mockCdp = {
      getOrOpenPage: vi.fn(async () => page),
    } as unknown as CdpClient;
    const captchaProvider = new TestableGeminiProvider(mockCdp, new SelectorResolver(store));

    const err = await captchaProvider
      .execute({ prompt: 'Hello', newChat: true, timeoutMs: 10000 })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CaptchaRequiredError);
    expect((err as CaptchaRequiredError).provider).toBe('gemini');
    expect((err as CaptchaRequiredError).matchedSignal).toBe('google.com/sorry');
    expect((err as CaptchaRequiredError).message).toMatch(/complete the verification manually/i);
    expect(page.waitForTimeout).not.toHaveBeenCalled();
  });

  it('detects visible reCAPTCHA / Turnstile widgets and ignores invisible badges', async () => {
    const invisiblePage = createInteractiveMockPage({
      '.g-recaptcha': [{ visible: false, text: '' }],
    });
    await expect(provider.testAssertNoAuthOrCaptcha(invisiblePage)).resolves.toBeUndefined();

    const turnstilePage = createInteractiveMockPage({
      'iframe[src*="challenges.cloudflare.com"]': [{ visible: true, text: '' }],
    });
    await expect(provider.testAssertNoAuthOrCaptcha(turnstilePage)).rejects.toThrow(
      CaptchaRequiredError,
    );
  });

  it('detects "verify you are human" interstitial text only when promptInput is absent, avoiding false positives on short chats', async () => {
    await store.updateSelectors('gemini', { promptInput: ['textarea.prompt'] }, { merge: false });

    // Interstitial page: no promptInput present -> fails fast on iteration 1 without waiting 500ms
    const interstitialPage = createInteractiveMockPage({
      body: [{ visible: true, text: 'Please verify you are human to continue.' }],
    });
    await expect(provider.testWaitForPromptInput(interstitialPage, 25000)).rejects.toThrow(
      CaptchaRequiredError,
    );
    expect(interstitialPage.waitForTimeout).not.toHaveBeenCalled();

    // Legitimate short chat discussing CAPTCHAs: promptInput IS visible -> must NOT false-positive
    const shortChatPage = createInteractiveMockPage({
      'textarea.prompt': [{ visible: true, text: '', tagName: 'textarea' }],
      body: [{ visible: true, text: 'User: How do sites implement "verify you are human" checks?' }],
    });
    const resolved = await provider.testWaitForPromptInput(shortChatPage, 5000);
    expect(resolved.selector).toBe('textarea.prompt');

    // Long chat transcript without promptInput also ignored by body-text length guard
    const longTranscriptPage = createInteractiveMockPage({
      body: [
        {
          visible: true,
          text: `${'Normal conversation content. '.repeat(200)}How do sites implement "verify you are human" checks?`,
        },
      ],
    });
    await expect(provider.testAssertNoAuthOrCaptcha(longTranscriptPage)).resolves.toBeUndefined();
  });

  it('fails fast during waitForResponse if a post-submit auth redirect or CAPTCHA appears', async () => {
    const sorryPage = createInteractiveMockPage(
      {},
      {
        url: 'https://www.google.com/sorry/index?continue=https://gemini.google.com/app',
        title: 'Sorry...',
      },
    );

    await expect(
      provider.testWaitForResponse(sorryPage, { count: 0, text: '' }, 60000, []),
    ).rejects.toThrow(CaptchaRequiredError);
    expect(sorryPage.waitForTimeout).toHaveBeenCalledTimes(1);

    const enterpriseCaptchaPage = createInteractiveMockPage({
      'iframe[src*="recaptcha/enterprise/anchor"]:not([src*="size=invisible"])': [
        { visible: true, text: '' },
      ],
    });
    await expect(
      provider.testWaitForResponse(enterpriseCaptchaPage, { count: 0, text: '' }, 60000, []),
    ).rejects.toThrow(CaptchaRequiredError);
    expect(enterpriseCaptchaPage.waitForTimeout).toHaveBeenCalledTimes(1);

    const expiredSessionPage = createInteractiveMockPage(
      {},
      {
        url: 'https://accounts.google.com/ServiceLogin',
      },
    );
    await expect(
      provider.testWaitForResponse(expiredSessionPage, { count: 0, text: '' }, 60000, []),
    ).rejects.toThrow(AuthRequiredError);
    expect(expiredSessionPage.waitForTimeout).toHaveBeenCalledTimes(1);
  });

  it('GeminiWebProvider switches between chat and task modes and skips click when already active', async () => {
    await store.updateSelectors(
      'gemini',
      {
        chatModeButton: ['button.chat-tab'],
        taskModeButton: ['button.task-tab'],
      },
      { merge: false },
    );

    const clicks: string[] = [];
    const page = createInteractiveMockPage({
      'button.chat-tab': [
        {
          visible: true,
          text: 'Chat',
          ariaPressed: 'true',
          onClick: () => clicks.push('chat'),
        },
      ],
      'button.task-tab': [
        {
          visible: true,
          text: 'Task',
          ariaPressed: 'false',
          onClick: () => clicks.push('task'),
        },
      ],
    });

    const alreadyChat = await provider.testTrySelectMode(page, 'chat', []);
    expect(alreadyChat).toBe('chat');
    expect(clicks).toEqual([]);

    const switchedTask = await provider.testTrySelectMode(page, 'task', []);
    expect(switchedTask).toBe('task');
    expect(clicks).toEqual(['task']);
  });

  it('trySelectModel skips locked/disabled model options (e.g., locked Carbon)', async () => {
    await store.updateSelectors(
      'gemini',
      {
        modelSelector: ['button.model-picker'],
        modelOption: ['button[role="menuitem"]'],
      },
      { merge: false },
    );

    const clicked: string[] = [];
    const page = createInteractiveMockPage({
      'button.model-picker': [{ visible: true, text: 'Neon' }],
      'button[role="menuitem"]': [
        {
          visible: true,
          text: 'Code & complex work\nCarbon',
          locked: true,
          onClick: () => clicked.push('Carbon-locked'),
        },
        {
          visible: true,
          text: 'Deeper analysis\nNeon',
          onClick: () => clicked.push('Neon'),
        },
      ],
    });

    const lockedResult = await provider.testTrySelectModel(page, 'Carbon', []);
    expect(lockedResult.selected).toBe('Neon');
    expect(lockedResult.warning).toContain('Carbon');
    expect(clicked).toEqual([]);
  });

  it('AiStudioProvider filters model drawer using search input when visible', async () => {
    await store.updateSelectors(
      'aistudio',
      {
        modelSelector: ['button.ai-model-picker'],
        modelOption: ['ms-model-card'],
      },
      { merge: false },
    );

    const events: string[] = [];
    const page = createInteractiveMockPage({
      'button.ai-model-picker': [{ visible: true, text: 'Gemini Helium' }],
      'input[placeholder*="Search for a model" i], input[aria-label*="Search for a model" i]': [
        {
          visible: true,
          text: '',
          onFill: (val) => events.push(`search:${val}`),
        },
      ],
      'ms-model-card': [
        {
          visible: true,
          text: 'Gemini Neon\ngemini-4-neon',
          onClick: () => events.push('pick:Gemini Neon'),
        },
      ],
    });

    const aiStudio = new TestableAiStudioProvider({} as CdpClient, new SelectorResolver(store));
    const selected = await aiStudio.testTrySelectModel(page, 'Gemini Neon', []);

    expect(selected.selected).toBe('Gemini Neon');
    expect(selected.warning).toBeUndefined();
    expect(events).toEqual(['search:Gemini Neon', 'pick:Gemini Neon']);
  });

  it('htmlToMarkdown preserves fenced code blocks and strips Material icon ligatures', () => {
    const html = `
      <div>
        <h2>Findings</h2>
        <p>Use <code>foo()</code> carefully:</p>
        <div class="code-block">
          <button><mat-icon>content_copy</mat-icon>Copy</button>
          <span aria-hidden="true">arrow_circle_down</span>
          <pre><code class="language-ts">const x = 1 &lt; 2;</code></pre>
        </div>
      </div>
    `;
    const md = htmlToMarkdown(html);
    expect(md).toContain('## Findings');
    expect(md).toContain('`foo()`');
    expect(md).toContain('```ts\nconst x = 1 < 2;\n```');
    expect(md).not.toContain('content_copy');
    expect(md).not.toContain('arrow_circle_down');
  });

  it('isThinkingPlaceholder detects transient thinking labels accurately', () => {
    expect(isThinkingPlaceholder('Thinking...')).toBe(true);
    expect(isThinkingPlaceholder('Thinking…')).toBe(true);
    expect(isThinkingPlaceholder('Reasoning...')).toBe(true);
    expect(isThinkingPlaceholder('Thinking about architecture, here are 3 options.')).toBe(false);
  });

  it('extracts matched model line instead of menu subtitle ("Everyday help" -> "Helium")', async () => {
    await store.updateSelectors(
      'gemini',
      {
        modelSelector: ['button.model-picker'],
        modelOption: ['[role="menuitemradio"]'],
      },
      { merge: false },
    );

    const page = createInteractiveMockPage({
      'button.model-picker': [{ visible: true, text: 'Neon' }],
      '[role="menuitemradio"]': [
        { visible: true, text: 'Everyday help\nNew\nHelium' },
      ],
    });

    const result = await provider.testTrySelectModel(page, 'Helium', []);
    expect(result.selected).toBe('Helium');
    expect(result.warning).toBeUndefined();
  });

  it('htmlToMarkdown placeholder-protects generics, JSX, and entities in fenced & inline code', () => {
    const html = `
      <div>
        <p>Generic: <code>Map&lt;K, V&gt;</code> and JSX <code>&lt;div className=&quot;x&quot;&gt;</code></p>
        <pre><code class="language-ts">function fn&lt;T, U&gt;(a: Map&lt;K, V&gt;) { return &amp;lt;tag&amp;gt;; }</code></pre>
      </div>
    `;
    const md = htmlToMarkdown(html);
    expect(md).toContain('`Map<K, V>`');
    expect(md).toContain('`<div className="x">`');
    expect(md).toContain('```ts\nfunction fn<T, U>(a: Map<K, V>) { return &lt;tag&gt;; }\n```');
  });

  it('isProviderErrorReply detects transient Gemini error replies and ignores normal answers', () => {
    expect(
      isProviderErrorReply('I seem to be encountering an error. Please try again later.'),
    ).toBe(true);
    expect(
      isProviderErrorReply('I encountered an error doing what you asked. Could you try again?'),
    ).toBe(true);
    expect(
      isProviderErrorReply('Something went wrong. Please try again.'),
    ).toBe(true);
    expect(
      isProviderErrorReply('Here is a detailed explanation of why an error can occur in Node.js.'),
    ).toBe(false);
  });

  it('isAiStudioNewChatUrl matches /prompts/new_chat even with ?model=... query parameters', () => {
    expect(isAiStudioNewChatUrl('https://aistudio.google.com/prompts/new_chat')).toBe(true);
    expect(
      isAiStudioNewChatUrl('https://aistudio.google.com/prompts/new_chat?model=gemini-4-neon'),
    ).toBe(true);
    expect(
      isAiStudioNewChatUrl('https://aistudio.google.com/prompts/1eIegBcENSACwEp6smgCrIk9aj0Iwo4ZG'),
    ).toBe(false);
    expect(isAiStudioNewChatUrl('https://gemini.google.com/app')).toBe(false);
  });

  it('waitForResponse throws ProviderTransientError on timeout so orchestrator can auto-fail over', async () => {
    const emptyPage = createInteractiveMockPage({});
    await expect(
      provider.testWaitForResponse(emptyPage, { count: 0, text: '' }, 50, []),
    ).rejects.toThrow(ProviderTransientError);
  });
});
