import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { cacheFingerprint, parseTranslation, translate, translateWithSettings, validateRequest } from '../src/core';
import { DEFAULT_SETTINGS, endpointPattern, getSettings, saveSettings, validateSettings } from '../src/store';
import type { Settings, TranslateRequest } from '../src/types';

const settings: Settings = {
  endpoint: 'https://provider.example/v1/chat/completions', model: 'test-model',
  apiKey: 'private-test-key', targetLanguage: '简体中文', glossary: 'bank = 银行',
};
const request: TranslateRequest = {
  title: 'Example', context: 'Financial report.',
  segments: [{ id: 'a', text: 'The bank did not raise rates.' }, { id: 'b', text: 'It may do so later.' }],
};
const translated = [{ id: 'b', text: '它可能会在以后这样做。' }, { id: 'a', text: '银行没有加息。' }];
function success(segments = translated): Response {
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ segments }) } }] });
}

test('settings allow only HTTPS or loopback HTTP and reject credential-bearing URLs', () => {
  assert.equal(endpointPattern('https://provider.example/v1/chat/completions'), 'https://provider.example/*');
  assert.equal(endpointPattern('http://127.0.0.1:8989/v1/chat/completions'), 'http://127.0.0.1/*');
  for (const endpoint of ['http://provider.example/v1', 'file:///tmp/key', 'https://user:pass@provider.example/v1',
    'https://provider.example/v1#', 'https://provider.example/v1#part', 'not a url']) {
    assert.throws(() => endpointPattern(endpoint));
  }
  assert.throws(() => validateSettings(DEFAULT_SETTINGS));
  assert.throws(() => validateSettings({ ...settings, model: '' }));
  assert.throws(() => validateSettings({ ...settings, apiKey: '' }));
  assert.equal(validateSettings({ ...settings, endpoint: 'http://localhost:1234/v1/chat/completions', apiKey: '' }).apiKey, '');
  assert.equal(validateSettings({ ...settings, endpoint: 'https://localhost/v1/chat/completions', apiKey: '' }).apiKey, '');
  assert.throws(() => validateSettings({ ...settings, endpoint: 'https://localhost.evil.example/v1', apiKey: '' }));
});

test('request validation enforces limits and rejects duplicate IDs without modifying source text', () => {
  assert.deepEqual(validateRequest(request), request);
  assert.throws(() => validateRequest({ ...request, segments: [] }));
  assert.throws(() => validateRequest({ ...request, segments: Array.from({ length: 9 }, (_, i) => ({ id: String(i), text: 'x' })) }));
  assert.throws(() => validateRequest({ ...request, context: 'x'.repeat(6001) }));
  assert.throws(() => validateRequest({ ...request, title: 'x'.repeat(501) }));
  assert.throws(() => validateRequest({ ...request, segments: [{ id: 'a', text: 'x'.repeat(6001) }] }));
  assert.throws(() => validateRequest({ ...request, segments: [{ id: 'a', text: 'x'.repeat(6000) }, { id: 'b', text: 'x'.repeat(6000) }, { id: 'c', text: 'x' }] }));
  assert.throws(() => validateRequest({ ...request, segments: [{ id: 'a', text: 'x' }, { id: 'a', text: 'y' }] }));
  assert.throws(() => validateRequest({ ...request, segments: [{ id: 'a', text: '  ' }] }));
  assert.deepEqual(validateRequest({ ...request, endpoint: 'https://attacker.example' }), request);
});

test('JSON translations are aligned by ID; missing, duplicated, unknown and incomplete output fails', () => {
  assert.deepEqual(parseTranslation(JSON.stringify({ segments: translated }), request), [translated[1], translated[0]]);
  for (const output of [
    '{"segments":', JSON.stringify({ segments: [translated[0]] }),
    JSON.stringify({ segments: [translated[0], translated[0]] }),
    JSON.stringify({ segments: [translated[0], { id: 'unknown', text: '内容' }] }),
    JSON.stringify({ segments: [translated[0], { id: 'a', text: ' ' }] }),
    JSON.stringify({ segments: translated, explanation: 'extra text' }),
  ]) assert.throws(() => parseTranslation(output, request));
  const markup = '<img src=x onerror=alert(1)>';
  assert.equal(parseTranslation(JSON.stringify({ segments: [{ id: 'x', text: markup }] }), { segments: [{ id: 'x', text: 'x' }], context: '' })[0].text, markup);
});

test('mock provider receives configured endpoint and a bounded text-only payload', async () => {
  let calls = 0;
  const mockFetch: typeof fetch = async (url, init) => {
    calls++;
    assert.equal(url, settings.endpoint);
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.credentials, 'omit');
    assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer ${settings.apiKey}`);
    const payload = JSON.parse(String(init?.body));
    const input = JSON.parse(payload.messages[1].content);
    assert.deepEqual(input.segments, request.segments);
    assert.equal(input.context, request.context);
    assert.equal(input.glossary, settings.glossary);
    assert.equal(payload.model, settings.model);
    assert.equal(payload.stream, false);
    assert.equal(payload.messages[0].role, 'system');
    assert.equal(JSON.stringify(payload).includes(settings.apiKey), false);
    return success();
  };
  assert.deepEqual(await translateWithSettings(request, settings, mockFetch), { segments: [translated[1], translated[0]], cached: false });
  assert.equal(calls, 1);
});

test('local keyless providers omit the Authorization header', async () => {
  await translateWithSettings(request, { ...settings, endpoint: 'http://localhost:11434/v1/chat/completions', apiKey: '' }, async (_url, init) => {
    assert.equal(new Headers(init?.headers).has('Authorization'), false);
    return success();
  });
});

test('429 is retried at most once and a long Retry-After does not trigger an early retry', async () => {
  let calls = 0;
  const mockFetch: typeof fetch = async () => {
    calls++;
    return calls === 1 ? new Response(null, { status: 429, headers: { 'Retry-After': '0' } }) : success();
  };
  await translateWithSettings(request, settings, mockFetch);
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(translateWithSettings(request, settings, async () => {
    calls++;
    return new Response(null, { status: 429, headers: { 'Retry-After': '0' } });
  }), /限流/);
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(translateWithSettings(request, settings, async () => {
    calls++;
    return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
  }), /限流/);
  assert.equal(calls, 1);
});

test('authentication, malformed output and unknown network outcomes never trigger blind retries or expose secrets', async () => {
  for (const makeResponse of [
    async () => new Response(settings.apiKey, { status: 401 }),
    async () => { throw new Error(`Could not reach ${settings.apiKey}`); },
    async () => Response.json({ choices: [{ finish_reason: 'length', message: { content: settings.apiKey } }] }),
    async () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'not JSON ' + settings.apiKey } }] }),
  ]) {
    let calls = 0;
    await assert.rejects(translateWithSettings(request, settings, async () => { calls++; return makeResponse(); }), (error: Error) => {
      assert.equal(error.message.includes(settings.apiKey), false);
      return true;
    });
    assert.equal(calls, 1);
  }
});

test('oversized provider output is rejected before JSON parsing', async () => {
  await assert.rejects(translateWithSettings(request, settings, async () => new Response('x'.repeat(512_001))), /过大/);
});

test('cache fingerprints change with translation context and configuration, but do not include the key', async () => {
  const original = await cacheFingerprint(request, settings);
  for (const changed of [
    { ...settings, model: 'other' }, { ...settings, endpoint: 'https://other.example/v1/chat/completions' },
    { ...settings, targetLanguage: 'English' }, { ...settings, glossary: 'bank = 河岸' },
  ]) assert.notEqual(await cacheFingerprint(request, changed), original);
  for (const changed of [
    { ...request, title: 'Different document' }, { ...request, context: 'A river bank.' },
    { ...request, segments: [{ id: 'a', text: 'Another sentence.' }] },
  ]) assert.notEqual(await cacheFingerprint(changed, settings), original);
  assert.equal(await cacheFingerprint(request, { ...settings, apiKey: 'new-private-key' }), original);
});

test('shared concurrency is two and queued cancellation never reaches the provider', async () => {
  let running = 0, maximum = 0, calls = 0;
  const unblock: Array<() => void> = [];
  const mockFetch: typeof fetch = async () => {
    calls++; running++; maximum = Math.max(maximum, running);
    await new Promise<void>(resolve => unblock.push(resolve));
    running--;
    return success();
  };
  const first = translateWithSettings(request, settings, mockFetch);
  const second = translateWithSettings(request, settings, mockFetch);
  const controller = new AbortController();
  const cancelled = translateWithSettings(request, settings, mockFetch, controller.signal);
  const rejected = assert.rejects(cancelled, /停止/);
  await nextTurn();
  assert.equal(calls, 2);
  controller.abort();
  await rejected;
  unblock.splice(0).forEach(resolve => resolve());
  await Promise.all([first, second]);
  assert.equal(maximum, 2);
  assert.equal(calls, 2);
});

test('waiting requests are bounded to twenty and cancelled waiters release their places', async () => {
  const unblock: Array<() => void> = [];
  let calls = 0;
  const mockFetch: typeof fetch = async () => {
    calls++;
    await new Promise<void>(resolve => unblock.push(resolve));
    return success();
  };
  const activeTasks = [translateWithSettings(request, settings, mockFetch), translateWithSettings(request, settings, mockFetch)];
  const controllers = Array.from({ length: 20 }, () => new AbortController());
  const waitingTasks = controllers.map(controller => assert.rejects(translateWithSettings(request, settings, mockFetch, controller.signal), /停止/));
  await assert.rejects(translateWithSettings(request, settings, mockFetch), /任务过多/);
  controllers.forEach(controller => controller.abort());
  await Promise.all(waitingTasks);
  const replacement = new AbortController();
  const replacedTask = assert.rejects(translateWithSettings(request, settings, mockFetch, replacement.signal), /停止/);
  replacement.abort();
  await replacedTask;
  unblock.splice(0).forEach(resolve => resolve());
  await Promise.all(activeTasks);
  assert.equal(calls, 2);
});

test('25-second timeout stops an in-flight request without retrying', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const task = translateWithSettings(request, settings, async (_url, init) => {
    calls++;
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    });
  });
  const rejected = assert.rejects(task, /超时/);
  await nextTurn();
  t.mock.timers.tick(25_000);
  await rejected;
  assert.equal(calls, 1);
  t.mock.timers.reset();
});

test('storage privacy is initialized before reading keys and network permission is checked again before fetch', async t => {
  const previousChrome = globalThis.chrome;
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.chrome = previousChrome; globalThis.fetch = previousFetch; });
  let releaseStorage!: () => void;
  let reads = 0, saved: Settings | undefined, permissionChecks = 0, fetches = 0;
  globalThis.chrome = {
    storage: { local: {
      setAccessLevel: (access: unknown) => {
        assert.deepEqual(access, { accessLevel: 'TRUSTED_CONTEXTS' });
        return new Promise<void>(resolve => { releaseStorage = resolve; });
      },
      get: async () => { reads++; return saved ? { settings: saved } : {}; },
      set: async (value: { settings: Settings }) => { saved = value.settings; },
    } },
    permissions: { contains: async (value: unknown) => {
      assert.deepEqual(value, { origins: ['https://provider.example/*'] });
      permissionChecks++;
      return permissionChecks === 1;
    } },
  } as unknown as typeof chrome;
  const loading = getSettings();
  await nextTurn();
  assert.equal(reads, 0);
  releaseStorage();
  assert.deepEqual(await loading, DEFAULT_SETTINGS);
  await saveSettings(settings);
  globalThis.fetch = async () => { fetches++; return success(); };
  await assert.rejects(translate(request), /尚未授权/);
  assert.equal(permissionChecks, 2);
  assert.equal(fetches, 0);
});
