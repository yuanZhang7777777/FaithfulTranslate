import { clearCache, translate } from './core';
import { getSettings, initializeStorage, SafeError, validateSettings } from './store';
import type { TranslationReply } from './types';

void initializeStorage().catch(() => {});

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !sender.url) return false;
  let url: URL;
  try { url = new URL(sender.url); } catch { return false; }
  const trusted = sender.url.startsWith(chrome.runtime.getURL(''));
  if (!trusted && url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (!message || typeof message !== 'object') return false;
  const input = message as Record<string, unknown>;
  if (!['translate', 'status', 'clearCache'].includes(String(input.type))) return false;
  if (input.type === 'clearCache' && !trusted) {
    sendResponse({ ok: false, error: '只有扩展设置页面可以清除翻译缓存。' });
    return false;
  }
  void (async () => {
    try {
      await initializeStorage();
      if (input.type === 'translate') {
        const result = await translate(input.request as Parameters<typeof translate>[0]);
        sendResponse({ ok: true, result } satisfies TranslationReply);
      } else if (input.type === 'status') {
        const settings = await getSettings();
        let configured = false;
        try { validateSettings(settings); configured = true; } catch { /* A fresh install is not configured. */ }
        sendResponse({ configured, targetLanguage: settings.targetLanguage });
      } else {
        await clearCache();
        sendResponse({ ok: true });
      }
    } catch (error) {
      sendResponse({ ok: false, error: error instanceof SafeError ? error.message : '翻译操作失败，请稍后重试。' });
    }
  })();
  return true;
});
