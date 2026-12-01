export {};
const status = document.querySelector<HTMLElement>('#status')!;
function show(message: string, error = false) { status.textContent = message; status.classList.toggle('error', error); }
chrome.runtime.sendMessage({ type: 'status' }).then(result => {
  document.querySelector('#connection')!.textContent = result?.configured ? `译为${result.targetLanguage} · 服务已配置` : '请先在设置中连接你的翻译服务。';
}).catch(() => show('无法读取扩展状态，请重新加载扩展。', true));
async function send(type: string, extra: object = {}) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !/^https?:/.test(tab.url ?? '')) throw new Error('请在普通 HTTP / HTTPS 网页上使用。PDF 请通过“打开 PDF”选择文件。');
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
  const response = await chrome.tabs.sendMessage(tab.id, { type, ...extra });
  if (!response?.ok) throw new Error(response?.error ?? '页面未响应，请刷新后重试。');
  show(response.message ?? '已开始，可关闭此面板继续阅读。');
  return response;
}
const actions: Record<string, string> = { 'translate-page': 'FT_PAGE_TOGGLE', 'restore-page': 'FT_PAGE_RESTORE', 'native-subtitles': 'FT_SUBTITLES_NATIVE', 'stop-subtitles': 'FT_SUBTITLES_STOP' };
for (const [id, type] of Object.entries(actions)) document.getElementById(id)!.addEventListener('click', () => send(type).catch(error => show(error.message, true)));
document.querySelector('#options')!.addEventListener('click', () => chrome.runtime.openOptionsPage());
document.querySelector('#pdf')!.addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('reader.html') }));
document.querySelector<HTMLInputElement>('#subtitle-file')!.addEventListener('change', async event => {
  try {
    const file = (event.target as HTMLInputElement).files?.[0]; if (!file) return;
    if (file.size > 2_000_000) throw new Error('字幕文件请控制在 2 MB 内。');
    await send('FT_SUBTITLES_IMPORT', { text: await file.text(), format: file.name.split('.').pop() });
  } catch (error) { show((error as Error).message, true); }
});
document.querySelector('#export-subtitles')!.addEventListener('click', async () => {
  try {
    const response = await send('FT_SUBTITLES_EXPORT');
    const url = URL.createObjectURL(new Blob([response.text], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = 'faithful-bilingual.srt'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) { show((error as Error).message, true); }
});
