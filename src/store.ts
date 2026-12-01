import type { Settings } from './types';

export class SafeError extends Error {}

export const DEFAULT_SETTINGS: Settings = {
  endpoint: '', model: '', apiKey: '', targetLanguage: '简体中文', glossary: '',
};

export function endpointPattern(endpoint: string): string {
  let url: URL;
  try { url = new URL(endpoint); } catch { throw new SafeError('请输入完整的 API 接口 URL。'); }
  if (url.username || url.password || endpoint.includes('#')) {
    throw new SafeError('API 地址不能包含用户名、密码或 URL 片段。');
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new SafeError('API 地址必须使用 HTTPS；HTTP 仅支持 localhost 或 127.0.0.1。');
  }
  // Host permissions cover all ports; the provider request still uses the exact configured URL.
  return `${url.protocol}//${url.hostname}/*`;
}

export function validateSettings(value: unknown): Settings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new SafeError('设置格式无效。');
  }
  const input = value as Record<string, unknown>;
  const limits: Record<keyof Settings, number> = {
    endpoint: 2048, model: 200, apiKey: 4096, targetLanguage: 80, glossary: 6000,
  };
  const result = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(limits) as (keyof Settings)[]) {
    if (typeof input[key] !== 'string' || input[key].length > limits[key]) {
      throw new SafeError('设置包含无效或过长的内容。');
    }
    result[key] = input[key].trim();
  }
  if (!result.targetLanguage) throw new SafeError('请填写目标语言。');
  if (!result.endpoint || !result.model) throw new SafeError('请填写完整的 API 接口地址和模型。');
  endpointPattern(result.endpoint);
  const hostname = new URL(result.endpoint).hostname;
  if (!result.apiKey && hostname !== 'localhost' && hostname !== '127.0.0.1') {
    throw new SafeError('远程 API 必须填写 API Key；本机服务可留空。');
  }
  return result;
}

let ready: Promise<void> | undefined;
export async function initializeStorage(): Promise<void> {
  try {
    ready ??= chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
    await ready;
  } catch {
    ready = undefined;
    throw new SafeError('无法初始化扩展的私有设置存储。');
  }
}

export async function getSettings(): Promise<Settings> {
  await initializeStorage();
  let saved: unknown;
  try { saved = (await chrome.storage.local.get('settings')).settings; }
  catch { throw new SafeError('无法读取扩展设置。'); }
  if (saved === undefined) return { ...DEFAULT_SETTINGS };
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
    throw new SafeError('已保存的设置格式无效，请重新保存设置。');
  }
  return validateSettings({ ...DEFAULT_SETTINGS, ...saved });
}

export async function saveSettings(value: unknown): Promise<Settings> {
  const settings = validateSettings(value);
  await initializeStorage();
  try { await chrome.storage.local.set({ settings }); }
  catch { throw new SafeError('无法保存扩展设置。'); }
  return settings;
}
