import type { Page } from 'playwright-core';
import { BaseWebProvider } from './base-provider.js';
import type { ProviderName, SelectorRole, ThinkingLevel } from '../types.js';

const MODEL_DRAWER_SEARCH_SELECTOR =
  'input[placeholder*="Search for a model" i], input[aria-label*="Search for a model" i]';

const THINKING_LEVEL_SELECTOR =
  'mat-select[aria-label*="Thinking" i], button[aria-label*="Thinking level" i], ms-thinking-level-selector mat-select, ms-thinking-level-selector button';

const WELCOME_MODAL_BUTTON_SELECTOR =
  '.mat-mdc-dialog-panel button:has-text("Continue"), .mat-mdc-dialog-panel button:has-text("Got it")';

/**
 * Returns true if the URL points to AI Studio's unsaved new-chat route,
 * even when query parameters like `?model=...` are present.
 */
export function isAiStudioNewChatUrl(url: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.pathname.replace(/\/+$/, '') === '/prompts/new_chat';
  } catch {
    return url.includes('/prompts/new_chat');
  }
}

/**
 * Automation driver for Google AI Studio (https://aistudio.google.com/prompts/new_chat).
 */
export class AiStudioProvider extends BaseWebProvider {
  readonly name: ProviderName = 'aistudio';

  protected override async dismissBlockingModals(page: Page): Promise<void> {
    try {
      const btn = page.locator(WELCOME_MODAL_BUTTON_SELECTOR).first();
      if ((await btn.count()) > 0 && (await btn.isVisible().catch(() => false))) {
        await btn.click();
        await page.waitForTimeout(150);
      }
    } catch {
      // ignore if no modal present
    }
  }

  protected override async tryAttachFiles(
    _page: Page,
    _filePaths: string[],
    _healedSelectors: Array<{ role: SelectorRole; selector: string }>,
  ): Promise<boolean> {
    // AI Studio's Angular file input ignores raw setInputFiles(); return false so
    // BaseWebProvider uses the fast programmatic inline textarea fill instead.
    return false;
  }

  protected override async trySelectModel(
    page: Page,
    requestedModel: string,
    healedSelectors: Array<{ role: SelectorRole; selector: string }>,
  ): Promise<{ selected?: string; warning?: string }> {
    // If AI Studio's Run Settings sidebar is collapsed, open it before resolving modelSelector
    const existing = await this.resolver.tryResolve(page, this.name, 'modelSelector', {
      requireVisible: true,
      allowSelfHeal: false,
    });
    if (!existing) {
      try {
        const openBtn = page
          .locator(
            'button[aria-label*="Open run settings" i], button[aria-label*="Toggle run settings" i]',
          )
          .first();
        if ((await openBtn.count()) > 0 && (await openBtn.isVisible().catch(() => false))) {
          await openBtn.click();
          await page.waitForTimeout(200);
        }
      } catch {
        // ignore if button not present
      }
    }
    return super.trySelectModel(page, requestedModel, healedSelectors);
  }

  protected override async filterModelOptions(
    page: Page,
    requestedModel: string,
  ): Promise<void> {
    try {
      const searchInput = page.locator(MODEL_DRAWER_SEARCH_SELECTOR).first();
      if ((await searchInput.count()) > 0 && (await searchInput.isVisible().catch(() => false))) {
        await searchInput.fill(requestedModel);
        await page.waitForTimeout(150);
      }
    } catch {
      // ignore if drawer has no search input
    }
  }

  protected override async trySelectThinkingLevel(
    page: Page,
    level: ThinkingLevel,
  ): Promise<void> {
    try {
      const control = page.locator(THINKING_LEVEL_SELECTOR).first();
      if ((await control.count()) === 0 || !(await control.isVisible().catch(() => false))) {
        return;
      }

      const currentText = (await control.innerText().catch(() => '')).toLowerCase();
      if (currentText.includes(level)) return;

      await control.click();
      await page.waitForTimeout(150);

      const option = page
        .locator('mat-option, [role="option"], [role="menuitem"]')
        .filter({ hasText: new RegExp(`^\\s*${level}\\b`, 'i') })
        .first();
      if ((await option.count()) > 0 && (await option.isVisible().catch(() => false))) {
        await option.click();
        await page.waitForTimeout(100);
      } else {
        await page.keyboard.press('Escape').catch(() => {});
      }
    } catch {
      await page.keyboard.press('Escape').catch(() => {});
    }
  }

  protected override async resolveFinalUrl(
    page: Page,
    onFinalUrlResolved?: (url: string) => void,
  ): Promise<string> {
    const currentUrl = page.url();
    // Non-blocking: return immediately instead of stalling 3s; update sessions.json asynchronously
    // once Google Drive assigns the permanent /prompts/<id> URL.
    if (
      isAiStudioNewChatUrl(currentUrl) &&
      onFinalUrlResolved &&
      typeof page.on === 'function'
    ) {
      let done = false;
      const cleanup = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (typeof page.off === 'function') {
          page.off('framenavigated', handler);
        }
      };
      const handler = () => {
        try {
          const nextUrl = page.url();
          if (nextUrl && !isAiStudioNewChatUrl(nextUrl) && nextUrl.includes('/prompts/')) {
            cleanup();
            onFinalUrlResolved(nextUrl);
          }
        } catch {
          cleanup();
        }
      };
      const timer = setTimeout(cleanup, 30_000);
      if (typeof timer.unref === 'function') {
        timer.unref();
      }
      page.on('framenavigated', handler);
    }
    return currentUrl;
  }

  protected override async keyboardSubmitFallback(page: Page): Promise<void> {
    // AI Studio uses Ctrl+Enter (or Meta+Enter on macOS) to trigger Run
    const shortcut = process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter';
    await page.keyboard.press(shortcut);
  }
}
