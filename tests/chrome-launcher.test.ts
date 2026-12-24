import { describe, expect, it } from 'vitest';
import { detectProviderFromUrl } from '../src/browser/cdp-client.js';
import { buildChromeArgs, getCandidateChromePaths } from '../src/browser/chrome-launcher.js';

describe('Chrome Launcher & URL detection', () => {
  it('returns platform-specific Chrome candidate paths', () => {
    const win = getCandidateChromePaths('win32', {
      LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local',
      PROGRAMFILES: 'C:\\Program Files',
    });
    expect(win.some((p) => p.includes('chrome.exe'))).toBe(true);

    const mac = getCandidateChromePaths('darwin', {});
    expect(mac.some((p) => p.includes('Google Chrome.app'))).toBe(true);

    const linux = getCandidateChromePaths('linux', {});
    expect(linux).toContain('/usr/bin/google-chrome');
  });

  it('builds Chrome CLI arguments with remote debugging port and profile dir', () => {
    const args = buildChromeArgs({
      port: 9222,
      userDataDir: '/tmp/profile',
    });
    expect(args).toContain('--remote-debugging-port=9222');
    expect(args).toContain('--user-data-dir=/tmp/profile');
    expect(args).toContain('https://gemini.google.com/app');
    expect(args).toContain('https://aistudio.google.com/prompts/new_chat');

    const noTabs = buildChromeArgs({
      port: 9333,
      userDataDir: '/tmp/profile',
      openUrls: [],
    });
    expect(noTabs).not.toContain('https://gemini.google.com/app');
  });

  it('detects provider from URL safely', () => {
    expect(detectProviderFromUrl('https://gemini.google.com/app/123')).toBe('gemini');
    expect(detectProviderFromUrl('https://aistudio.google.com/prompts/new_chat')).toBe('aistudio');
    expect(detectProviderFromUrl('https://example.com')).toBeUndefined();
    expect(detectProviderFromUrl('not-a-url')).toBeUndefined();
  });
});
