import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Locator, Page } from 'playwright-core';
import { QUOTA_ERROR_PATTERNS } from '../config/default-selectors.js';
import type { CdpClient } from '../browser/cdp-client.js';
import type { SelectorResolver } from '../browser/selector-resolver.js';
import {
  buildPromptWithFiles,
  loadAttachedFiles,
} from '../orchestrator/file-passthrough.js';
import {
  AuthRequiredError,
  CaptchaRequiredError,
  PromptTruncatedError,
  ProviderTransientError,
  QuotaExhaustedError,
  type GeminiMode,
  type ProviderName,
  type SelectorRole,
  type ThinkingLevel,
} from '../types.js';

export const GEMINI_MAX_FILES = 10;
export const GEMINI_ATTACH_PROMPT_THRESHOLD = 10_000;
export const GEMINI_MAX_PASTE_CHARS = 30_000;

export const CAPTCHA_WIDGET_SELECTORS: readonly string[] = [
  '#captcha-form',
  'iframe[src*="recaptcha/api2/bframe"]',
  'iframe[src*="recaptcha/enterprise/bframe"]',
  'iframe[src*="recaptcha/api2/anchor"]:not([src*="size=invisible"])',
  'iframe[src*="recaptcha/enterprise/anchor"]:not([src*="size=invisible"])',
  'iframe[src*="hcaptcha.com"]',
  'iframe[src*="challenges.cloudflare.com"]',
  '.cf-turnstile',
  '.g-recaptcha',
];

export const AUTH_TITLE_PATTERNS: readonly RegExp[] = [
  /^sign in\b.*google accounts/i,
  /^google accounts\b/i,
];

export const CAPTCHA_TITLE_PATTERNS: readonly RegExp[] = [
  /^sorry\b/i,
  /unusual traffic/i,
  /verify (?:that )?you(?:'re| are) (?:a )?human/i,
  /^just a moment\b/i,
  /attention required!?\s*\|\s*cloudflare/i,
];

export const CAPTCHA_TEXT_PATTERNS: readonly RegExp[] = [
  /our systems have detected unusual traffic/i,
  /unusual traffic from your computer network/i,
  /verify (?:that )?you(?:'re| are) (?:a )?human/i,
  /complete the (?:security|captcha) check/i,
  /please confirm you(?:'re| are) not a robot/i,
  /checking if the site connection is secure/i,
];

export function isThinkingPlaceholder(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return /^(?:thinking|reasoning|generating|searching)(?:\.{3}|…)?$/i.test(trimmed);
}

export function isProviderErrorReply(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 350) return false;
  return /^(?:i seem to be encountering an error|i encountered an error doing what you asked|something went wrong\.?\s*please try again)/i.test(
    trimmed,
  );
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

/**
 * Converts response container HTML into clean Markdown while stripping UI chrome
 * (buttons, Material icons, aria-hidden ligatures) and preserving fenced code blocks.
 */
export function htmlToMarkdown(html: string): string {
  if (!html || !html.trim()) return '';

  let s = html;
  // Strip UI chrome elements (buttons, icons, scripts, styles, aria-hidden labels)
  s = s.replace(/<script\b[\s\S]*?<\/script>/gi, '');
  s = s.replace(/<style\b[\s\S]*?<\/style>/gi, '');
  s = s.replace(/<mat-icon\b[\s\S]*?<\/mat-icon>/gi, '');
  s = s.replace(/<button\b[\s\S]*?<\/button>/gi, '');
  s = s.replace(/<svg\b[\s\S]*?<\/svg>/gi, '');
  s = s.replace(/<([a-z0-9-]+)\b[^>]*\baria-hidden=["']true["'][^>]*>[\s\S]*?<\/\1>/gi, '');

  // Placeholder-protect fenced <pre><code> blocks BEFORE any tag/Markdown transforms
  const codeBlocks: string[] = [];
  s = s.replace(
    /<pre\b[^>]*>\s*<code\b([^>]*)>([\s\S]*?)<\/code>\s*<\/pre>/gi,
    (_m, attrs: string, code: string) => {
      const langMatch = attrs.match(/language-([a-z0-9_+-]+)/i);
      const lang = langMatch ? langMatch[1] : '';
      const cleanCode = decodeHtmlEntities(code.replace(/<[^>]+>/g, ''));
      const maxTicks = (cleanCode.match(/`+/g) ?? []).reduce((m, r) => Math.max(m, r.length), 0);
      const fence = '`'.repeat(Math.max(3, maxTicks + 1));
      const token = `\u0000CODEBLOCK_${codeBlocks.length}\u0000`;
      codeBlocks.push(`\n${fence}${lang}\n${cleanCode.replace(/\n+$/, '')}\n${fence}\n`);
      return token;
    },
  );

  // Placeholder-protect inline <code> spans BEFORE any tag/Markdown transforms
  const inlineCodes: string[] = [];
  s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, code: string) => {
    const clean = decodeHtmlEntities(code.replace(/<[^>]+>/g, ''));
    const token = `\u0000INLINECODE_${inlineCodes.length}\u0000`;
    inlineCodes.push(clean.includes('`') ? `\`\` ${clean} \`\`` : `\`${clean}\``);
    return token;
  });

  // Headings
  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level: string, inner: string) => {
    const hashes = '#'.repeat(Number(level));
    return `\n\n${hashes} ${inner.replace(/<[^>]+>/g, '').trim()}\n\n`;
  });

  // Emphasis
  s = s.replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, '**$1**');
  s = s.replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, '*$1*');

  // Lists & line breaks & paragraphs
  s = s.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner: string) => `\n- ${inner.trim()}`);
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/p>/gi, '\n\n');
  s = s.replace(/<\/div>/gi, '\n');

  // Strip remaining HTML tags and decode entities ONLY on non-code text
  s = decodeHtmlEntities(s.replace(/<[^>]+>/g, ''));

  // Restore protected code placeholders verbatim (no double-decoding or tag stripping!)
  s = s.replace(/\u0000INLINECODE_(\d+)\u0000/g, (_m, idx: string) => inlineCodes[Number(idx)] ?? '');
  s = s.replace(/\u0000CODEBLOCK_(\d+)\u0000/g, (_m, idx: string) => codeBlocks[Number(idx)] ?? '');

  // Collapse excessive blank lines
  return s.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function stripUiChromeLigatures(text: string): string {
  return text
    .replace(/\n(?:arrow_circle_down|content_copy|thumb_up|thumb_down|share|more_vert|edit)\n/g, '\n')
    .replace(/\n(?:arrow_circle_down|content_copy)$/g, '')
    .trim();
}

export function isAuthRedirectUrl(url: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host === 'accounts.google.com' || host.endsWith('.accounts.google.com')) {
      return true;
    }
    if (
      (host === 'google.com' || host.endsWith('.google.com')) &&
      /^\/(?:ServiceLogin|v3\/signin|AccountChooser)(?:\/|$)/i.test(parsed.pathname)
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function matchCaptchaUrl(url: string): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (
      (host === 'google.com' || host.endsWith('.google.com')) &&
      /^\/sorry(?:\/|$)/i.test(parsed.pathname)
    ) {
      return 'google.com/sorry';
    }
    if (/\/(?:re)?captcha(?:\/|$)/i.test(parsed.pathname)) {
      return 'captcha-url';
    }
    return null;
  } catch {
    return null;
  }
}

export interface ProviderExecuteOptions {
  prompt: string;
  rawPrompt?: string;
  filePaths?: string[];
  requireNativeUpload?: boolean;
  mode?: GeminiMode;
  thinkingLevel?: ThinkingLevel;
  model?: string;
  sessionUrl?: string;
  newChat: boolean;
  timeoutMs: number;
  onFinalUrlResolved?: (url: string) => void;
}

export interface ProviderExecuteResult {
  response: string;
  url: string;
  modeSelected?: GeminiMode;
  modelSelected?: string;
  modelSelectionWarning?: string;
  healedSelectors: Array<{ role: SelectorRole; selector: string }>;
}

export interface ProviderDriver {
  readonly name: ProviderName;
  execute(options: ProviderExecuteOptions): Promise<ProviderExecuteResult>;
}

export function matchQuotaPattern(text: string): string | null {
  if (!text) return null;
  for (const pattern of QUOTA_ERROR_PATTERNS) {
    if (pattern.test(text)) {
      return pattern.source;
    }
  }
  return null;
}

export abstract class BaseWebProvider implements ProviderDriver {
  abstract readonly name: ProviderName;

  constructor(
    protected readonly cdp: CdpClient,
    protected readonly resolver: SelectorResolver,
  ) {}

  async execute(options: ProviderExecuteOptions): Promise<ProviderExecuteResult> {
    const healedSelectors: Array<{ role: SelectorRole; selector: string }> = [];
    const tempFilesToCleanup: string[] = [];

    try {
      const page = await this.cdp.getOrOpenPage(this.name, {
        targetUrl: options.sessionUrl,
        newChat: options.newChat,
      });

      // Fail fast on auth/CAPTCHA redirects or quota exhaustion BEFORE waiting 25s for promptInput
      await this.assertNoAuthOrCaptcha(page, { checkBodyText: false });
      await this.assertNoQuotaBanner(page);

      // Dismiss blocking welcome/onboarding modals if present (e.g., AI Studio welcome dialog)
      await this.dismissBlockingModals(page);

      // Wait for the prompt input to appear (SPA hydration can take a few seconds)
      const inputResolved = await this.waitForPromptInput(page, 25000);
      if (inputResolved.healed) {
        healedSelectors.push({ role: 'promptInput', selector: inputResolved.selector });
      }

      // Check again after SPA hydration
      await this.assertNoQuotaBanner(page);

      // Optional mode selection (e.g., Gemini Web Chat vs Task tab)
      let modeSelected: GeminiMode | undefined;
      if (options.mode) {
        modeSelected = await this.trySelectMode(page, options.mode, healedSelectors);
      }

      // Optional model selection (best-effort with accurate metadata + warning)
      let modelSelected: string | undefined;
      let modelSelectionWarning: string | undefined;
      if (options.model) {
        const modelResult = await this.trySelectModel(page, options.model, healedSelectors);
        modelSelected = modelResult.selected;
        modelSelectionWarning = modelResult.warning;
      }

      // Optional thinking level selection (e.g., AI Studio Low/Medium/High)
      if (options.thinkingLevel) {
        await this.trySelectThinkingLevel(page, options.thinkingLevel);
      }

      // Hybrid file attachment: try native input[type="file"] upload first, fall back to inlining
      let promptToSend = options.rawPrompt ?? options.prompt;
      let filesAttachedNatively = false;

      if (options.filePaths && options.filePaths.length > 0) {
        let uploadPaths = options.filePaths;

        // Gemini Web caps attachments at 10 files; bundle excess text files into one .md file
        if (this.name === 'gemini' && uploadPaths.length > GEMINI_MAX_FILES) {
          try {
            const loaded = await loadAttachedFiles(uploadPaths);
            const bundled = buildPromptWithFiles('# Attached Project Files', loaded);
            const bundleFile = path.join(
              os.tmpdir(),
              `gemini-pipeline-bundle-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.md`,
            );
            await fs.writeFile(bundleFile, bundled, 'utf-8');
            tempFilesToCleanup.push(bundleFile);
            uploadPaths = [bundleFile];
          } catch {
            // Fall back to direct upload attempt or inline fallback below
          }
        }

        filesAttachedNatively = await this.tryAttachFiles(page, uploadPaths, healedSelectors);
        if (!filesAttachedNatively) {
          if (options.requireNativeUpload) {
            throw new Error(
              `Native file upload failed on ${this.name} for file(s) that cannot be inlined as text.`,
            );
          }
          promptToSend = options.prompt;
        }
      }

      // On Gemini Web, attach large inline prompts (>10k chars) as a temp text file to avoid paste limits
      if (this.name === 'gemini' && promptToSend.length > GEMINI_ATTACH_PROMPT_THRESHOLD) {
        try {
          const promptFile = path.join(
            os.tmpdir(),
            `gemini-pipeline-prompt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`,
          );
          await fs.writeFile(promptFile, promptToSend, 'utf-8');
          tempFilesToCleanup.push(promptFile);

          const attachedPrompt = await this.tryAttachFiles(page, [promptFile], healedSelectors);
          if (attachedPrompt) {
            promptToSend =
              'Please carefully read and execute all instructions contained in the attached prompt file.';
          }
        } catch {
          // Continue to paste cap check below
        }
      }

      // Hard pre-paste guard for Gemini Web's 32,000-char inline paste cap
      if (this.name === 'gemini' && promptToSend.length > GEMINI_MAX_PASTE_CHARS) {
        throw new PromptTruncatedError(
          this.name,
          promptToSend.length,
          GEMINI_MAX_PASTE_CHARS,
          `Prompt (${promptToSend.length} chars) exceeds Gemini Web's safe inline limit (${GEMINI_MAX_PASTE_CHARS} chars) and file upload was unavailable.`,
        );
      }

      // Snapshot existing response count and last response text before sending
      const beforeState = await this.readLatestResponse(page);

      // Insert prompt text (with post-fill truncation verification)
      await this.fillPrompt(page, inputResolved.locator, promptToSend);

      // Submit prompt
      await this.submitPrompt(page, healedSelectors);

      // Wait for streaming response to finish
      const response = await this.waitForResponse(
        page,
        beforeState,
        options.timeoutMs,
        healedSelectors,
      );

      // Final quota check on response text itself
      const quotaMatch = matchQuotaPattern(response);
      if (quotaMatch && response.length < 400) {
        throw new QuotaExhaustedError(this.name, response, quotaMatch);
      }

      // Detect transient provider error replies so orchestrator can fail over instead of returning success
      if (isProviderErrorReply(response)) {
        throw new ProviderTransientError(this.name, response);
      }

      const finalUrl = await this.resolveFinalUrl(page, options.onFinalUrlResolved);

      return {
        response,
        url: finalUrl,
        modeSelected,
        modelSelected,
        modelSelectionWarning,
        healedSelectors,
      };
    } finally {
      for (const tmp of tempFilesToCleanup) {
        await fs.rm(tmp, { force: true }).catch(() => {});
      }
    }
  }

  protected async dismissBlockingModals(_page: Page): Promise<void> {
    // Subclasses (e.g., AI Studio welcome dialog) may override
  }

  protected async resolveFinalUrl(
    page: Page,
    _onFinalUrlResolved?: (url: string) => void,
  ): Promise<string> {
    return page.url();
  }

  protected async tryAttachFiles(
    page: Page,
    filePaths: string[],
    healedSelectors: Array<{ role: SelectorRole; selector: string }>,
  ): Promise<boolean> {
    if (filePaths.length === 0) return false;
    const uploadResolved = await this.resolver.tryResolve(page, this.name, 'fileUploadInput', {
      requireVisible: false,
      allowSelfHeal: false,
    });
    if (!uploadResolved) return false;

    if (uploadResolved.healed) {
      healedSelectors.push({ role: 'fileUploadInput', selector: uploadResolved.selector });
    }

    try {
      const target = uploadResolved.locator.first();
      if (typeof target.setInputFiles !== 'function') {
        return false;
      }
      await target.setInputFiles(filePaths);

      // Wait up to 4000ms for any visible upload spinner/progressbar to clear
      const deadline = Date.now() + 4000;
      await page.waitForTimeout(300);
      while (Date.now() < deadline) {
        const spinner = page
          .locator('[aria-busy="true"], mat-progress-spinner, [role="progressbar"]')
          .first();
        const count = await spinner.count().catch(() => 0);
        const visible = count > 0 ? await spinner.isVisible().catch(() => false) : false;
        if (!visible) break;
        await page.waitForTimeout(250);
      }
      return true;
    } catch {
      return false;
    }
  }

  protected async assertNoAuthOrCaptcha(
    page: Page,
    options?: { checkBodyText?: boolean },
  ): Promise<void> {
    const checkBodyText = options?.checkBodyText ?? true;
    const url = page.url();

    if (isAuthRedirectUrl(url)) {
      throw new AuthRequiredError(this.name, url);
    }

    const captchaUrlSignal = matchCaptchaUrl(url);
    if (captchaUrlSignal) {
      throw new CaptchaRequiredError(this.name, url, captchaUrlSignal);
    }

    const title = (await page.title().catch(() => '')).trim();
    if (title) {
      for (const pattern of AUTH_TITLE_PATTERNS) {
        if (pattern.test(title)) {
          throw new AuthRequiredError(this.name, url);
        }
      }
      for (const pattern of CAPTCHA_TITLE_PATTERNS) {
        if (pattern.test(title)) {
          throw new CaptchaRequiredError(this.name, url, title);
        }
      }
    }

    for (const selector of CAPTCHA_WIDGET_SELECTORS) {
      try {
        const loc = page.locator(selector);
        const count = await loc.count();
        const checkLimit = Math.min(count, 3);
        for (let i = 0; i < checkLimit; i++) {
          const visible = await loc.nth(i).isVisible().catch(() => false);
          if (visible) {
            throw new CaptchaRequiredError(this.name, url, selector);
          }
        }
      } catch (err) {
        if (err instanceof CaptchaRequiredError) {
          throw err;
        }
      }
    }

    if (checkBodyText) {
      await this.assertNoCaptchaBodyText(page);
    }
  }

  protected async assertNoCaptchaBodyText(page: Page): Promise<void> {
    const bodyText = (await page.locator('body').innerText().catch(() => '')).trim();
    if (bodyText.length > 0 && bodyText.length < 4000) {
      for (const pattern of CAPTCHA_TEXT_PATTERNS) {
        if (pattern.test(bodyText)) {
          throw new CaptchaRequiredError(this.name, page.url(), pattern.source);
        }
      }
    }
  }

  protected async waitForPromptInput(page: Page, timeoutMs: number) {
    const deadline = Date.now() + timeoutMs;
    let lastError: unknown;

    while (Date.now() < deadline) {
      await this.assertNoAuthOrCaptcha(page, { checkBodyText: false });
      try {
        return await this.resolver.resolve(page, this.name, 'promptInput', {
          requireVisible: true,
          allowSelfHeal: Date.now() > deadline - 5000,
        });
      } catch (err) {
        if (err instanceof AuthRequiredError || err instanceof CaptchaRequiredError) {
          throw err;
        }
        // Only run the body-text CAPTCHA interstitial heuristic when promptInput is absent
        await this.assertNoCaptchaBodyText(page);
        lastError = err;
        await page.waitForTimeout(500);
      }
    }

    await this.assertNoAuthOrCaptcha(page, { checkBodyText: true });

    // Final attempt with self-healing enabled
    try {
      return await this.resolver.resolve(page, this.name, 'promptInput', {
        requireVisible: true,
        allowSelfHeal: true,
      });
    } catch (err) {
      throw lastError ?? err;
    }
  }

  protected async fillPrompt(
    page: Page,
    inputLocator: Locator,
    prompt: string,
  ): Promise<void> {
    await inputLocator.click();
    const tagName = await inputLocator.evaluate((el) => el.tagName.toLowerCase());

    if (tagName === 'textarea' || tagName === 'input') {
      if (prompt.length > 5000) {
        // Bypass Playwright's locator.fill() 30s timeout on Angular cdkTextareaAutosize for large prompts
        await inputLocator.evaluate((el, text) => {
          const proto =
            el instanceof HTMLTextAreaElement
              ? HTMLTextAreaElement.prototype
              : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) {
            setter.call(el, text);
          } else {
            (el as HTMLTextAreaElement).value = text;
          }
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }, prompt);
      } else {
        await inputLocator.fill(prompt);
      }
    } else {
      // Contenteditable rich editor (e.g., Gemini's Quill/Lexical editor)
      await inputLocator.evaluate((el, text) => {
        const htmlEl = el as HTMLElement;
        htmlEl.focus();
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(htmlEl);
        selection?.removeAllRanges();
        selection?.addRange(range);

        const inserted = document.execCommand?.('insertText', false, text);
        if (!inserted) {
          htmlEl.textContent = text;
          htmlEl.dispatchEvent(new InputEvent('input', { bubbles: true, data: text }));
        }
      }, prompt);
    }

    // Verify the editor didn't silently truncate the prompt
    if (prompt.length >= 100) {
      const actualLength = await inputLocator
        .evaluate((el) => {
          if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
            return el.value.length;
          }
          return (el.textContent ?? '').length;
        })
        .catch(() => null);

      if (typeof actualLength === 'number' && actualLength < Math.floor(prompt.length * 0.9)) {
        throw new PromptTruncatedError(this.name, prompt.length, actualLength);
      }
    }

    // Brief tick for Angular/React to enable the Send/Run button
    await page.waitForTimeout(100);
  }

  protected async submitPrompt(
    page: Page,
    healedSelectors: Array<{ role: SelectorRole; selector: string }>,
  ): Promise<void> {
    const sendBtn = await this.resolver.tryResolve(page, this.name, 'sendButton', {
      requireVisible: true,
      allowSelfHeal: true,
    });

    if (sendBtn) {
      if (sendBtn.healed) {
        healedSelectors.push({ role: 'sendButton', selector: sendBtn.selector });
      }
      const disabled = await sendBtn.locator.isDisabled().catch(() => false);
      if (!disabled) {
        await sendBtn.locator.click();
        return;
      }
    }

    // Keyboard fallback (Ctrl+Enter works on AI Studio, Enter on Gemini)
    await this.keyboardSubmitFallback(page);
  }

  protected async keyboardSubmitFallback(page: Page): Promise<void> {
    await page.keyboard.press('Enter');
  }

  protected async trySelectMode(
    _page: Page,
    _mode: GeminiMode,
    _healedSelectors: Array<{ role: SelectorRole; selector: string }>,
  ): Promise<GeminiMode | undefined> {
    return undefined;
  }

  protected async trySelectThinkingLevel(_page: Page, _level: ThinkingLevel): Promise<void> {
    // Subclasses (e.g., AI Studio) may override
  }

  protected async filterModelOptions(_page: Page, _requestedModel: string): Promise<void> {
    // Subclasses (e.g., AI Studio drawer search) may override
  }

  protected async isOptionLockedOrDisabled(opt: Locator): Promise<boolean> {
    const disabled = await opt.isDisabled().catch(() => false);
    if (disabled) return true;

    const ariaDisabled = await opt.getAttribute('aria-disabled').catch(() => null);
    if (ariaDisabled === 'true') return true;

    try {
      const lockLocator = opt.locator(
        '[data-mat-icon-name="lock"], mat-icon:has-text("lock"), .lock-icon',
      );
      const lockCount = await lockLocator.count();
      for (let i = 0; i < Math.min(lockCount, 3); i++) {
        if (await lockLocator.nth(i).isVisible().catch(() => false)) {
          return true;
        }
      }
    } catch {
      // ignore if locator API isn't supported on mock/element
    }

    return false;
  }

  private extractModelDisplayName(optionText: string, requestedModel: string): string {
    const lines = optionText
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !/^(new|paid|beta)$/i.test(l));
    if (lines.length === 0) return requestedModel;
    const matchedLine = lines.find((line) => this.modelNameMatches(line, requestedModel));
    return matchedLine ?? lines[0]!;
  }

  protected async trySelectModel(
    page: Page,
    requestedModel: string,
    healedSelectors: Array<{ role: SelectorRole; selector: string }>,
  ): Promise<{ selected?: string; warning?: string }> {
    const picker = await this.resolver.tryResolve(page, this.name, 'modelSelector', {
      requireVisible: true,
      allowSelfHeal: true,
    });
    if (!picker) {
      return {
        warning: `Model picker not found for '${this.name}'; could not verify requested model '${requestedModel}'.`,
      };
    }

    if (picker.healed) {
      healedSelectors.push({ role: 'modelSelector', selector: picker.selector });
    }

    const currentInnerText = (await picker.locator.innerText().catch(() => '')).trim();
    const currentAriaLabel = (
      (await picker.locator.getAttribute('aria-label').catch(() => null)) ?? ''
    ).trim();
    const currentLabel = currentInnerText || currentAriaLabel;
    const currentModelClean = currentLabel
      ? currentLabel.replace(/^selected model:\s*/i, '').split('\n')[0]?.trim() || currentLabel
      : undefined;

    if (currentLabel && /\bshare\b/i.test(currentLabel)) {
      return {
        warning: `Skipped clicking '${currentModelClean}' because it looks like a Share button, not a model picker.`,
      };
    }

    try {
      if (currentLabel && this.modelNameMatches(currentLabel, requestedModel)) {
        return { selected: currentModelClean };
      }

      await picker.locator.click();
      await page.waitForTimeout(200);

      await this.filterModelOptions(page, requestedModel);

      const optionsResolved = await this.resolver.tryResolve(page, this.name, 'modelOption', {
        requireVisible: true,
        allowSelfHeal: false,
      });

      if (!optionsResolved) {
        await page.keyboard.press('Escape').catch(() => {});
        return {
          selected: currentModelClean,
          warning: `Requested model '${requestedModel}' could not be selected (no options found); continued with '${currentModelClean ?? 'unknown'}'.`,
        };
      }

      if (optionsResolved.healed) {
        healedSelectors.push({ role: 'modelOption', selector: optionsResolved.selector });
      }

      const allOptions = page.locator(optionsResolved.selector);
      const count = await allOptions.count();
      for (let i = 0; i < count; i++) {
        const opt = allOptions.nth(i);
        const text = (await opt.innerText().catch(() => '')).trim();
        if (!this.modelNameMatches(text, requestedModel)) continue;
        if (await this.isOptionLockedOrDisabled(opt)) continue;
        await opt.click();
        await page.waitForTimeout(150);
        return { selected: this.extractModelDisplayName(text, requestedModel) };
      }

      await page.keyboard.press('Escape').catch(() => {});
      return {
        selected: currentModelClean,
        warning: `Requested model '${requestedModel}' is unavailable or locked; continued with '${currentModelClean ?? 'unknown'}'.`,
      };
    } catch {
      await page.keyboard.press('Escape').catch(() => {});
      return {
        selected: currentModelClean,
        warning: `Failed while switching to model '${requestedModel}'; continued with '${currentModelClean ?? 'unknown'}'.`,
      };
    }
  }

  protected modelNameMatches(candidateText: string, requestedModel: string): boolean {
    const normCandidate = candidateText.toLowerCase().replace(/[\s_-]+/g, ' ').trim();
    const normRequested = requestedModel.toLowerCase().replace(/[\s_-]+/g, ' ').trim();
    if (!normCandidate || !normRequested) return false;

    const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const hasWordSequence = (haystack: string, needle: string): boolean => {
      const pattern = new RegExp(`(?:^|[^a-z0-9.])${escapeRegex(needle)}(?:$|[^a-z0-9.])`, 'i');
      return pattern.test(haystack);
    };

    if (hasWordSequence(normCandidate, normRequested)) return true;

    const tokens = normRequested.split(' ').filter((t) => t.length > 1 && t !== 'gemini');
    return tokens.length > 0 && tokens.every((t) => hasWordSequence(normCandidate, t));
  }

  protected async assertNoQuotaBanner(page: Page): Promise<void> {
    const bannerTexts = await this.resolver.collectVisibleTexts(page, this.name, 'quotaBanner');
    for (const text of bannerTexts) {
      const matched = matchQuotaPattern(text);
      if (matched) {
        throw new QuotaExhaustedError(this.name, text, matched);
      }
    }
  }

  protected async readLatestResponse(
    page: Page,
    options?: {
      allowSelfHeal?: boolean;
      healedSelectors?: Array<{ role: SelectorRole; selector: string }>;
    },
  ): Promise<{ count: number; text: string; settled?: boolean }> {
    const resolved = await this.resolver.tryResolve(page, this.name, 'responseContainer', {
      requireVisible: false,
      allowSelfHeal: options?.allowSelfHeal ?? false,
    });
    if (!resolved) {
      return { count: 0, text: '' };
    }

    if (resolved.healed && options?.healedSelectors) {
      options.healedSelectors.push({ role: 'responseContainer', selector: resolved.selector });
    }

    const all = page.locator(resolved.selector);
    const count = await all.count();
    if (count === 0) {
      return { count: 0, text: '' };
    }

    const last = all.nth(count - 1);
    let text = '';
    if (typeof last.innerHTML === 'function') {
      const html = await last.innerHTML().catch(() => '');
      if (html && html.includes('<')) {
        text = htmlToMarkdown(html);
        // Gemini Web's json-yaml-tree-view leaves <pre><code> empty; fall back to innerText
        if (
          html.includes('json-yaml-tree-view') &&
          /```[a-z0-9_+-]*\s*\n\s*```/i.test(text)
        ) {
          text = '';
        }
      }
    }
    if (!text) {
      const rawText = (await last.innerText().catch(() => '')).trim();
      text = stripUiChromeLigatures(rawText);
    }

    let settled: boolean | undefined;
    if (this.name === 'gemini') {
      let status: string | null = null;
      if (typeof last.evaluate === 'function') {
        status = await last
          .evaluate(
            (el) =>
              el.getAttribute('data-turn-status') ??
              el.closest('[data-turn-status]')?.getAttribute('data-turn-status') ??
              null,
          )
          .catch(() => null);
      } else if (typeof last.getAttribute === 'function') {
        status = await last.getAttribute('data-turn-status').catch(() => null);
      }
      if (status === 'settled') settled = true;
      else if (status === 'streaming' || status === 'generating' || status === 'pending') {
        settled = false;
      }
    }

    return { count, text, settled };
  }

  protected async isGenerating(page: Page, allowSelfHeal = false): Promise<boolean> {
    const stop = await this.resolver.tryResolve(page, this.name, 'stopButton', {
      requireVisible: true,
      allowSelfHeal,
    });
    return stop !== null;
  }

  protected async waitForResponse(
    page: Page,
    before: { count: number; text: string },
    timeoutMs: number,
    healedSelectors?: Array<{ role: SelectorRole; selector: string }>,
  ): Promise<string> {
    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;
    let lastText = '';
    let stableTicks = 0;
    let sawNewResponse = false;
    let sawGenerating = false;
    let attemptedResponseSelfHeal = false;
    let attemptedStopSelfHeal = false;
    let lastGuardCheckAt = 0;
    let lastGuardUrl = '';

    while (Date.now() < deadline) {
      await page.waitForTimeout(350);

      // Run auth/CAPTCHA/quota checks on first tick, URL change, or every >= 2000ms
      const currentUrl = page.url();
      const now = Date.now();
      if (
        lastGuardCheckAt === 0 ||
        currentUrl !== lastGuardUrl ||
        now - lastGuardCheckAt >= 2000
      ) {
        await this.assertNoAuthOrCaptcha(page, { checkBodyText: false });
        await this.assertNoQuotaBanner(page);
        lastGuardCheckAt = now;
        lastGuardUrl = currentUrl;
      }

      const shouldSelfHealStop = !sawGenerating && !attemptedStopSelfHeal && Date.now() - startedAt >= 2000;
      if (shouldSelfHealStop) {
        attemptedStopSelfHeal = true;
      }
      const generating = await this.isGenerating(page, shouldSelfHealStop);
      if (generating) {
        sawGenerating = true;
      }

      const shouldSelfHealResponse =
        !sawNewResponse &&
        !attemptedResponseSelfHeal &&
        ((sawGenerating && !generating) || Date.now() - startedAt >= 5000);

      if (shouldSelfHealResponse) {
        attemptedResponseSelfHeal = true;
      }

      const current = await this.readLatestResponse(page, {
        allowSelfHeal: shouldSelfHealResponse,
        healedSelectors,
      });

      const isPlaceholder = isThinkingPlaceholder(current.text);
      const isNew =
        !isPlaceholder &&
        (current.count > before.count ||
          (current.text.length > 0 && current.text !== before.text));

      if (isNew && current.text.length > 0) {
        sawNewResponse = true;

        // Fast path: Gemini Web explicitly marks completed turns with data-turn-status="settled"
        if (current.settled === true && !generating) {
          return current.text;
        }

        if (current.text === lastText && !generating && current.settled !== false) {
          stableTicks += 1;
          // Signal-driven completion: 1 confirmation tick when Stop button transitioned off, 2 ticks otherwise
          const requiredTicks = sawGenerating ? 1 : 2;
          if (stableTicks >= requiredTicks) {
            return current.text;
          }
        } else {
          lastText = current.text;
          stableTicks = 0;
        }
      } else if (sawNewResponse && !generating && lastText.length > 0 && !isThinkingPlaceholder(lastText)) {
        stableTicks += 1;
        const requiredTicks = sawGenerating ? 1 : 2;
        if (stableTicks >= requiredTicks) {
          return lastText;
        }
      }
    }

    throw new ProviderTransientError(
      this.name,
      `Timed out after ${timeoutMs}ms waiting for a completed response from ${this.name}${lastText ? ' (partial response received before completion)' : ''}.`,
    );
  }
}
