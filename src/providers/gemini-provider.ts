import type { Page } from 'playwright-core';
import { BaseWebProvider } from './base-provider.js';
import type { GeminiMode, ProviderName, SelectorRole } from '../types.js';

/**
 * Automation driver for Gemini Web (https://gemini.google.com/app).
 */
export class GeminiWebProvider extends BaseWebProvider {
  readonly name: ProviderName = 'gemini';

  protected override async trySelectMode(
    page: Page,
    mode: GeminiMode,
    healedSelectors: Array<{ role: SelectorRole; selector: string }>,
  ): Promise<GeminiMode | undefined> {
    const role: SelectorRole = mode === 'task' ? 'taskModeButton' : 'chatModeButton';
    const resolved = await this.resolver.tryResolve(page, this.name, role, {
      requireVisible: true,
      allowSelfHeal: true,
    });
    if (!resolved) return undefined;

    if (resolved.healed) {
      healedSelectors.push({ role, selector: resolved.selector });
    }

    const ariaPressed = await resolved.locator.getAttribute('aria-pressed').catch(() => null);
    const ariaSelected = await resolved.locator.getAttribute('aria-selected').catch(() => null);
    if (ariaPressed === 'true' || ariaSelected === 'true') {
      return mode;
    }

    await resolved.locator.click();
    await page.waitForTimeout(150);
    return mode;
  }

  protected override async keyboardSubmitFallback(page: Page): Promise<void> {
    await page.keyboard.press('Enter');
  }
}
