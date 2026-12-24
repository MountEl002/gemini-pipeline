import type { ProviderName, ProviderSelectors } from '../types.js';

export const PROVIDER_URLS: Record<ProviderName, string> = {
  gemini: 'https://gemini.google.com/app',
  aistudio: 'https://aistudio.google.com/prompts/new_chat',
};

export const PROVIDER_HOSTNAMES: Record<ProviderName, string> = {
  gemini: 'gemini.google.com',
  aistudio: 'aistudio.google.com',
};

/**
 * Ranked fallback selector chains for Gemini Web and Google AI Studio.
 * Ordered from most semantic/resilient (ARIA roles, labels, data attributes) to structural CSS fallbacks.
 */
export const DEFAULT_SELECTORS: Record<ProviderName, ProviderSelectors> = {
  gemini: {
    promptInput: [
      'div[data-test-id="prompt-input"]',
      'rich-textarea div.ql-editor[contenteditable="true"]',
      'div.ql-editor[contenteditable="true"][role="textbox"]',
      'div[contenteditable="true"][aria-label*="Describe a task" i]',
      'div[contenteditable="true"][data-placeholder*="Describe a task" i]',
      'textarea[placeholder*="Describe a task" i]',
      'div[contenteditable="true"][aria-label*="Enter a prompt" i]',
      'div[contenteditable="true"][aria-label*="prompt" i]',
      'div[role="textbox"][contenteditable="true"]',
      'textarea[aria-label*="prompt" i]',
    ],
    sendButton: [
      'button[aria-label="Send message"]',
      'button[aria-label*="Send" i]:not([disabled])',
      'button.send-button',
      'button[data-test-id="send-button"]',
      'button[mattooltip*="Submit" i]',
    ],
    stopButton: [
      'button[aria-label="Stop response"]',
      'button[aria-label*="Stop" i]',
      'button.stop-button',
      'mat-icon[data-mat-icon-name="stop"]',
    ],
    responseContainer: [
      'section[data-test-id="model-response"] [data-model-response-turn-id]',
      'section[data-test-id="model-response"]',
      'model-response message-content .markdown',
      'model-response .model-response-text',
      'message-content .markdown',
      'model-response',
      '[data-message-author-role="model"]',
    ],
    modelSelector: [
      'button[data-test-id="bard-mode-menu-button"]',
      'button[aria-label*="model" i]',
      'bard-mode-switcher button',
      'button.logo-pill-btn',
      'button:has-text("Neon")',
      'button:has-text("Helium")',
      'button:has-text("Carbon")',
    ],
    modelOption: [
      '[role="menuitemradio"]',
      'button[role="menuitem"]',
      'div[role="menuitem"]',
      '.mat-mdc-menu-item',
      '[role="option"]',
    ],
    newChatButton: [
      'a[aria-label="Gemini – new chat"]',
      'button[aria-label="New chat"]',
      'a[aria-label="New chat"]',
      'button[data-test-id="new-chat-button"]',
      'a[href="/app"]',
    ],
    quotaBanner: [
      '[role="alert"]',
      '.error-banner',
      '.limit-banner',
      'mat-snack-bar-container',
      'simple-snack-bar',
    ],
    fileUploadInput: [
      'input[type="file"]',
    ],
    chatModeButton: [
      'button[role="tab"]:has-text("Chat")',
      '[role="tab"]:has-text("Chat")',
      'button[aria-label="Chat"]',
      '[role="radio"]:has-text("Chat")',
      'button:has-text("Chat")',
    ],
    taskModeButton: [
      'button[role="tab"]:has-text("Task")',
      '[role="tab"]:has-text("Task")',
      'button[aria-label="Task"]',
      '[role="radio"]:has-text("Task")',
      'button:has-text("Task")',
    ],
  },
  aistudio: {
    promptInput: [
      'textarea[aria-label="Enter a prompt"]',
      'textarea[aria-label*="Type something" i]',
      'textarea[aria-label*="prompt" i]',
      'ms-autosize-textarea textarea',
      'ms-prompt-input-wrapper textarea',
      'footer textarea',
      'textarea[placeholder*="Type something" i]',
      'div[contenteditable="true"][role="textbox"]',
    ],
    sendButton: [
      'button.ctrl-enter-submits',
      'button[aria-label="Run"]',
      'run-button button',
      'button.run-button',
      'button[type="submit"]',
    ],
    stopButton: [
      'button.ctrl-enter-submits:has-text("Stop")',
      'button[aria-label*="Stop" i]',
      'button[aria-label*="Cancel" i]',
      'run-button button:has-text("Stop")',
    ],
    responseContainer: [
      'ms-chat-turn.agent-turn:not(.thought-activity-host) ms-text-chunk',
      'ms-chat-turn[data-turn-role="Model"] .model-prompt-container',
      'ms-chat-turn .turn-content',
      'ms-cmark-node',
      '.chat-turn-container.model',
      '[data-turn-role="Model"]',
    ],
    modelSelector: [
      'ms-model-selector button',
      'button.model-selector-card.model-selector-card-button',
      'button[aria-label*="Model" i]',
      'button[aria-label*="Model selection" i]',
      'mat-select[aria-label*="Model" i]',
      '.model-selector-card',
      '.model-selector-button',
      'button.model-selector',
      'button:has-text("Gemini Neon")',
      'button:has-text("Gemini Helium")',
      'button:has-text("Gemini Hydrogen")',
      'button:has-text("Gemini 3.8 Flash")',
    ],
    modelOption: [
      'button.content-button',
      'mat-option',
      '[role="option"]',
      'button[role="option"]',
      '[role="menuitem"]',
      'ms-model-option',
      'ms-model-card',
      '.model-card',
      '[data-model-id]',
    ],
    newChatButton: [
      'a[href="/prompts/new_chat"]',
      'button[aria-label*="Create new prompt" i]',
      'button[aria-label*="New chat" i]',
    ],
    quotaBanner: [
      '[role="alert"]',
      '.mat-mdc-snack-bar-label',
      'mat-snack-bar-container',
      '.error-message',
      'ms-error-banner',
    ],
    fileUploadInput: [
      'input[type="file"]',
    ],
    chatModeButton: [],
    taskModeButton: [],
  },
};

export const QUOTA_ERROR_PATTERNS: RegExp[] = [
  /reached your limit/i,
  /usage limit/i,
  /rate limit/i,
  /quota exceeded/i,
  /resource exhausted/i,
  /resource_exhausted/i,
  /too many requests/i,
  /\b429\b/,
  /you'?ve hit (?:the|your) limit/i,
  /try again (?:later|in \d+)/i,
  /limit has been reached/i,
  /daily limit/i,
  /capacity limit/i,
];

export function cloneDefaultSelectors(provider: ProviderName): ProviderSelectors {
  const source = DEFAULT_SELECTORS[provider];
  return {
    promptInput: [...source.promptInput],
    sendButton: [...source.sendButton],
    stopButton: [...source.stopButton],
    responseContainer: [...source.responseContainer],
    modelSelector: [...source.modelSelector],
    modelOption: [...source.modelOption],
    newChatButton: [...source.newChatButton],
    quotaBanner: [...source.quotaBanner],
    fileUploadInput: [...source.fileUploadInput],
    chatModeButton: [...source.chatModeButton],
    taskModeButton: [...source.taskModeButton],
  };
}
