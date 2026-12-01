import test from 'node:test';
import assert from 'node:assert/strict';

type Listener = (message: unknown, sender: chrome.runtime.MessageSender, reply: (response: unknown) => void) => boolean;
let listener: Listener;
globalThis.chrome = {
  runtime: {
    id: 'test-extension', getURL: (path: string) => `chrome-extension://test-extension/${path}`,
    onMessage: { addListener: (handler: Listener) => { listener = handler; } },
  },
  storage: { local: {
    setAccessLevel: async () => {},
    get: async () => ({ settings: {
      endpoint: 'https://provider.example/v1/chat/completions', model: 'test', apiKey: 'never-return-this-key',
      targetLanguage: '简体中文', glossary: '',
    } }),
  } },
} as unknown as typeof chrome;
await import('../src/background');

test('background rejects foreign senders, privileged operations from pages and unknown messages', () => {
  const replies: unknown[] = [];
  const reply = (value: unknown) => replies.push(value);
  assert.equal(listener({ type: 'status' }, { id: 'other', url: 'https://example.com' }, reply), false);
  assert.equal(listener({ type: 'status' }, { id: 'test-extension', url: 'file:///private' }, reply), false);
  assert.equal(listener({ type: 'saveSettings', apiKey: 'attacker' }, { id: 'test-extension', url: 'https://example.com' }, reply), false);
  assert.deepEqual(replies, []);
  assert.equal(listener({ type: 'clearCache' }, { id: 'test-extension', url: 'https://example.com' }, reply), false);
  assert.deepEqual(replies, [{ ok: false, error: '只有扩展设置页面可以清除翻译缓存。' }]);
});

test('status returns only configuration state and target language', async () => {
  const response = await new Promise<unknown>(resolve => {
    assert.equal(listener({ type: 'status' }, { id: 'test-extension', url: 'https://example.com' }, resolve), true);
  });
  assert.deepEqual(response, { configured: true, targetLanguage: '简体中文' });
  assert.equal(JSON.stringify(response).includes('never-return-this-key'), false);
});

test('invalid translation requests return a safe error without invoking network access', async () => {
  const response = await new Promise<unknown>(resolve => {
    assert.equal(listener({ type: 'translate', request: { segments: [], endpoint: 'https://attacker.example' } },
      { id: 'test-extension', url: 'https://example.com' }, resolve), true);
  });
  assert.deepEqual(response, { ok: false, error: '每批必须包含 1 至 8 个段落。' });
});
