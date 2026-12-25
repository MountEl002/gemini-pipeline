import type { Page } from 'playwright-core';
import {
  SELECTOR_ROLES,
  type DomElementCandidate,
  type DomInspectionResult,
  type ProviderName,
  type ProviderSelectors,
  type SelectorHealthEntry,
  type SelectorRole,
} from '../types.js';

interface RawDomScan {
  inputs: DomElementCandidate[];
  buttons: DomElementCandidate[];
  responses: DomElementCandidate[];
  banners: DomElementCandidate[];
}

export interface InspectDomOptions {
  /**
   * Roles for which suggestions should be generated even if a configured selector
   * matched an element (e.g., during Tier 2 self-healing when a visible element wasn't found).
   */
  forceRoles?: SelectorRole[];
}

const HIDDEN_OK_ROLES = new Set<SelectorRole>(['fileUploadInput']);

/**
 * Evaluates configured selectors against a live Playwright page and runs heuristic
 * candidate discovery for inputs, buttons, response containers, and alert banners.
 */
export async function inspectLiveDom(
  page: Page,
  provider: ProviderName,
  selectors: ProviderSelectors,
  options?: InspectDomOptions,
): Promise<DomInspectionResult> {
  const url = page.url();
  let title = '';
  try {
    title = await page.title();
  } catch {
    title = '';
  }

  const selectorHealth: SelectorHealthEntry[] = [];
  for (const role of SELECTOR_ROLES) {
    const configured = selectors[role];
    const requireVisible = !HIDDEN_OK_ROLES.has(role);
    let matchedSelector: string | null = null;
    let matchCount = 0;

    for (const sel of configured) {
      try {
        const locator = page.locator(sel);
        const count = await locator.count();
        if (count === 0) continue;

        if (!requireVisible) {
          matchedSelector = sel;
          matchCount = count;
          break;
        }

        const checkLimit = Math.min(count, 5);
        let hasVisible = false;
        for (let i = 0; i < checkLimit; i++) {
          if (await locator.nth(i).isVisible().catch(() => false)) {
            hasVisible = true;
            break;
          }
        }

        if (hasVisible) {
          matchedSelector = sel;
          matchCount = count;
          break;
        }
      } catch {
        // invalid selector syntax or page navigated; skip
      }
    }

    selectorHealth.push({
      role,
      configured,
      matchedSelector,
      matchCount,
      status: matchedSelector ? 'ok' : 'missing',
    });
  }

  const candidates: RawDomScan = await page.evaluate(() => {
    const isVisible = (el: Element): boolean => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      const style = window.getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
    };

    const attrEscape = (value: string): string => value.replace(/["\\]/g, '\\$&');
    const identEscape = (value: string): string => {
      if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
        return CSS.escape(value);
      }
      return value.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
    };

    const buildSuggestedSelector = (el: Element): string => {
      const tag = el.tagName.toLowerCase();

      const dataTestIdHyphen = el.getAttribute('data-test-id');
      if (dataTestIdHyphen) {
        return `${tag}[data-test-id="${attrEscape(dataTestIdHyphen)}"]`;
      }

      const dataTestId = el.getAttribute('data-testid');
      if (dataTestId) {
        return `${tag}[data-testid="${attrEscape(dataTestId)}"]`;
      }

      const ariaLabel = el.getAttribute('aria-label');
      if (ariaLabel && ariaLabel.length <= 60) {
        return `${tag}[aria-label="${attrEscape(ariaLabel)}"]`;
      }

      const id = el.getAttribute('id');
      if (id && !/\d{4,}/.test(id)) {
        return `#${identEscape(id)}`;
      }

      const placeholder = el.getAttribute('placeholder');
      if (placeholder && placeholder.length <= 60) {
        return `${tag}[placeholder="${attrEscape(placeholder)}"]`;
      }

      const role = el.getAttribute('role');
      if (el.getAttribute('contenteditable') === 'true') {
        return role
          ? `${tag}[contenteditable="true"][role="${attrEscape(role)}"]`
          : `${tag}[contenteditable="true"]`;
      }

      if (role) return `${tag}[role="${attrEscape(role)}"]`;

      const classes = Array.from(el.classList)
        .filter((c) => c.length > 2 && !/^(ng-|cdk-|mat-mdc-button-touch)/.test(c))
        .slice(0, 2)
        .map((c) => identEscape(c));
      if (classes.length > 0) {
        return `${tag}.${classes.join('.')}`;
      }

      return tag;
    };

    const serialize = (el: Element): DomElementCandidate => ({
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') ?? undefined,
      ariaLabel: el.getAttribute('aria-label') ?? undefined,
      placeholder: el.getAttribute('placeholder') ?? undefined,
      testId: el.getAttribute('data-test-id') ?? el.getAttribute('data-testid') ?? undefined,
      id: el.getAttribute('id') ?? undefined,
      className:
        typeof el.className === 'string' && el.className.trim()
          ? el.className.trim().slice(0, 120)
          : undefined,
      text: (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 100) || undefined,
      contentEditable: el.getAttribute('contenteditable') === 'true' ? true : undefined,
      visible: isVisible(el),
      suggestedSelector: buildSuggestedSelector(el),
    });

    const inputs = Array.from(
      document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]'),
    )
      .slice(0, 20)
      .map(serialize);

    const buttons = Array.from(
      document.querySelectorAll('button, [role="button"], a[aria-label]'),
    )
      .filter((el) => isVisible(el))
      .slice(0, 35)
      .map(serialize);

    const responses = Array.from(
      document.querySelectorAll(
        'section[data-test-id="model-response"], ms-text-chunk, model-response, message-content, ms-chat-turn, ms-cmark-node, .markdown, [data-message-author-role="model"], [data-turn-role="Model"]',
      ),
    )
      .slice(0, 15)
      .map(serialize);

    const banners = Array.from(
      document.querySelectorAll(
        '[role="alert"], mat-snack-bar-container, simple-snack-bar, .error-banner, .error-message, ms-error-banner',
      ),
    )
      .slice(0, 10)
      .map(serialize);

    return { inputs, buttons, responses, banners };
  });

  const suggestedUpdates = deriveSuggestedUpdates(
    selectorHealth,
    candidates,
    options?.forceRoles,
    provider,
  );

  return {
    provider,
    url,
    title,
    inspectedAt: new Date().toISOString(),
    selectorHealth,
    suggestedUpdates,
    candidates,
  };
}

/**
 * Pure heuristic mapper from DOM candidates to suggested selector chains for broken roles.
 */
export function deriveSuggestedUpdates(
  health: SelectorHealthEntry[],
  candidates: RawDomScan,
  forceRoles?: SelectorRole[],
  provider?: ProviderName,
): Partial<Record<SelectorRole, string[]>> {
  const targetRoles = new Set<SelectorRole>(
    health.filter((entry) => entry.status === 'missing').map((entry) => entry.role),
  );
  if (forceRoles) {
    for (const r of forceRoles) {
      targetRoles.add(r);
    }
  }

  const suggestions: Partial<Record<SelectorRole, string[]>> = {};

  if (targetRoles.has('promptInput')) {
    const ranked = candidates.inputs
      .filter((c) => c.visible)
      .sort((a, b) => scorePromptInput(b) - scorePromptInput(a))
      .map((c) => c.suggestedSelector);
    if (ranked.length > 0) {
      suggestions.promptInput = Array.from(new Set(ranked)).slice(0, 3);
    }
  }

  if (targetRoles.has('sendButton')) {
    const ranked = candidates.buttons
      .filter(
        (c) =>
          matchesKeywords(c, ['send', 'run', 'submit']) &&
          !matchesKeywords(c, ['close', 'settings']),
      )
      .map((c) => c.suggestedSelector);
    if (ranked.length > 0) {
      suggestions.sendButton = Array.from(new Set(ranked)).slice(0, 3);
    }
  }

  if (targetRoles.has('stopButton')) {
    const ranked = candidates.buttons
      .filter((c) => matchesKeywords(c, ['stop', 'cancel']))
      .map((c) => c.suggestedSelector);
    if (ranked.length > 0) {
      suggestions.stopButton = Array.from(new Set(ranked)).slice(0, 3);
    }
  }

  if (targetRoles.has('modelSelector')) {
    const ranked = candidates.buttons
      .filter(
        (c) =>
          matchesWordKeywords(c, [
            'model',
            'gemini',
            'flash',
            'pro',
            '2.5',
            '2.0',
            '3.8',
            'neon',
            'helium',
            'carbon',
            'hydrogen',
            'thinking',
          ]) && !matchesWordKeywords(c, ['share', 'close', 'delete', 'reset', 'settings']),
      )
      .map((c) => c.suggestedSelector);
    if (ranked.length > 0) {
      suggestions.modelSelector = Array.from(new Set(ranked)).slice(0, 3);
    }
  }

  if (targetRoles.has('chatModeButton') && provider !== 'aistudio') {
    const ranked = candidates.buttons
      .filter((c) => matchesExactLabel(c, 'chat'))
      .map((c) => c.suggestedSelector);
    if (ranked.length > 0) {
      suggestions.chatModeButton = Array.from(new Set(ranked)).slice(0, 3);
    }
  }

  if (targetRoles.has('taskModeButton') && provider !== 'aistudio') {
    const ranked = candidates.buttons
      .filter((c) => matchesExactLabel(c, 'task'))
      .map((c) => c.suggestedSelector);
    if (ranked.length > 0) {
      suggestions.taskModeButton = Array.from(new Set(ranked)).slice(0, 3);
    }
  }

  if (targetRoles.has('newChatButton')) {
    const ranked = candidates.buttons
      .filter((c) => matchesKeywords(c, ['new chat', 'create new', 'new prompt']))
      .map((c) => c.suggestedSelector);
    if (ranked.length > 0) {
      suggestions.newChatButton = Array.from(new Set(ranked)).slice(0, 3);
    }
  }

  if (targetRoles.has('responseContainer')) {
    const ranked = candidates.responses
      .filter((c) => c.visible)
      .map((c) => c.suggestedSelector);
    if (ranked.length > 0) {
      suggestions.responseContainer = Array.from(new Set(ranked)).slice(0, 3);
    }
  }

  if (targetRoles.has('quotaBanner')) {
    const ranked = candidates.banners
      .filter((c) => c.visible)
      .map((c) => c.suggestedSelector);
    if (ranked.length > 0) {
      suggestions.quotaBanner = Array.from(new Set(ranked)).slice(0, 3);
    }
  }

  return suggestions;
}

function scorePromptInput(c: DomElementCandidate): number {
  let score = 0;
  const blob = `${c.ariaLabel ?? ''} ${c.placeholder ?? ''} ${c.className ?? ''}`.toLowerCase();
  if (blob.includes('prompt')) score += 5;
  if (blob.includes('describe a task')) score += 5;
  if (blob.includes('ask') || blob.includes('type something') || blob.includes('message')) score += 4;
  if (c.tag === 'textarea') score += 3;
  if (c.contentEditable) score += 3;
  if (c.role === 'textbox') score += 2;
  return score;
}

function matchesExactLabel(c: DomElementCandidate, label: string): boolean {
  const target = label.toLowerCase();
  const text = (c.text ?? '').trim().toLowerCase();
  const aria = (c.ariaLabel ?? '').trim().toLowerCase();
  return text === target || aria === target;
}

function matchesKeywords(c: DomElementCandidate, keywords: string[]): boolean {
  const blob = `${c.ariaLabel ?? ''} ${c.text ?? ''} ${c.testId ?? ''} ${c.className ?? ''}`.toLowerCase();
  return keywords.some((kw) => blob.includes(kw));
}

function matchesWordKeywords(c: DomElementCandidate, keywords: string[]): boolean {
  const blob = `${c.ariaLabel ?? ''} ${c.text ?? ''} ${c.testId ?? ''} ${c.className ?? ''}`.toLowerCase();
  return keywords.some((kw) => {
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^a-z0-9.])${escaped}(?:$|[^a-z0-9.])`, 'i').test(blob);
  });
}
