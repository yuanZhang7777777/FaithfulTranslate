import { getSettings, saveSettings, validateSettings, endpointPattern } from './store';
import { clearCache } from './core';
import type { Settings, TranslationReply } from './types';

const status = document.querySelector<HTMLParagraphElement>('#status')!;
const fields = ['endpoint', 'model', 'apiKey', 'targetLanguage', 'glossary'] as const;
const input = (key: keyof Settings) => document.getElementById(key) as HTMLInputElement;
function show(message: string, error = false) { status.textContent = message; status.classList.toggle('error', error); }
getSettings().then(settings => { for (const key of fields) input(key).value = settings[key]; }).catch(error => show(String(error.message), true));
document.querySelector('form')!.addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const settings = validateSettings(Object.fromEntries(fields.map(key => [key, input(key).value])));
    // Request within the user's click; reading storage first can lose the permission gesture.
    const allowed = await chrome.permissions.request({ origins: [endpointPattern(settings.endpoint)] });
    if (!allowed) throw new Error('未授予接口访问权限，设置尚未保存。');
    await saveSettings(settings);
    show('已保存。可以回到网页开始翻译，或打开 PDF 阅读器。');
  } catch (error) { show((error as Error).message, true); }
});
document.querySelector<HTMLButtonElement>('#test')!.addEventListener('click', async event => {
  const button = event.currentTarget as HTMLButtonElement;
  button.disabled = true; show('正在使用已保存的设置测试连接…');
  try {
    const reply = await chrome.runtime.sendMessage({ type: 'translate', request: { segments: [{ id: 'connection-test', text: 'Translation connection is ready.' }], context: '', title: 'Connection test' } }) as TranslationReply;
    if (!reply.ok) throw new Error(reply.error);
    const result = reply.result;
    show(`连接成功：${result.segments[0].text}${result.cached ? '（使用已验证的缓存；清空缓存可重新请求）' : ''}`);
  } catch (error) { show((error as Error).message, true); }
  finally { button.disabled = false; }
});
document.querySelector('#clear-cache')!.addEventListener('click', async () => {
  try { await clearCache(); show('译文缓存已清空，设置和术语保留。'); }
  catch (error) { show((error as Error).message, true); }
});
