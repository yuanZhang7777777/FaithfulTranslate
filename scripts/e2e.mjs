import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, cp, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const temporary = await mkdtemp(join(tmpdir(), 'faithful-e2e-'));
const extension = join(temporary, 'extension');
await cp(resolve('dist'), extension, { recursive: true });
const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'));
// Only the isolated test copy gets fixture access. The shipped manifest stays optional/activeTab.
manifest.host_permissions = ['http://127.0.0.1/*'];
await writeFile(join(extension, 'manifest.json'), JSON.stringify(manifest));
await mkdir('test-results', { recursive: true });
let requests = 0;
const records = [];
const server = createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    let body = ''; for await (const chunk of req) body += chunk;
    const input = JSON.parse(body); const task = JSON.parse(input.messages[1].content);
    requests++; records.push({ model: input.model, segments: task.segments, context: task.context });
    assert.equal(req.headers.authorization, 'Bearer local-test-only');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ segments: task.segments.slice().reverse().map(segment => ({ id: segment.id, text: `演示译文：${segment.text}` })) }) } }] }));
  } else {
    res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' });
    res.end(`<!doctype html><html lang="en"><head><title>Reading fixture</title><style>body{font:18px/1.8 system-ui;max-width:920px;margin:50px auto;color:#24382f;background:#f5f4ef}h1{font-size:38px}video{width:640px;height:280px;background:#22392e}a{color:#27624b}</style></head><body><main><h1>Read with the context intact</h1><p id="first">This model may not improve every result. Read the <a href="#second">original evidence</a> before drawing conclusions.</p><p id="second">The delivery cost is 12.50 USD, not 125 USD. Numbers and uncertainty must remain unchanged.</p><ul><li id="list-item">A list item with <strong>inline emphasis</strong> must stay readable.</li></ul><video controls></video></main><script>const video=document.querySelector('video'); const track=video.addTextTrack('subtitles','English','en'); track.mode='hidden';track.addCue(new VTTCue(0,5,'The result is uncertain.'));track.addCue(new VTTCue(5,9,'Check the original evidence.'));</script></body></html>`);
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const failures = [];
let context;
function pdfFixture() {
  const content1 = 'BT /F1 20 Tf 50 770 Td (Faithful PDF fixture) Tj ET\nBT /F1 12 Tf 50 700 Td (Left column first paragraph.) Tj 0 -18 Td (The amount is 12.50 USD.) Tj ET\nBT /F1 12 Tf 320 700 Td (Right column second paragraph.) Tj 0 -18 Td (Evidence remains uncertain.) Tj ET';
  const content2 = 'BT /F1 20 Tf 50 770 Td (Second page) Tj ET\nBT /F1 12 Tf 50 700 Td (Continuation of the original evidence.) Tj ET';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${content1.length} >>\nstream\n${content1}\nendstream`, `<< /Length ${content2.length} >>\nstream\n${content2}\nendstream`];
  let text = '%PDF-1.4\n'; const offsets = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(text)); text += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const start = Buffer.byteLength(text); text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) text += `${String(offset).padStart(10, '0')} 00000 n \n`;
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(text);
}
try {
  context = await chromium.launchPersistentContext(join(temporary, 'profile'), { ...(process.env.E2E_BROWSER_PATH ? { executablePath: process.env.E2E_BROWSER_PATH } : { channel: 'chromium' }), headless: true, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`], viewport: { width: 1400, height: 950 } });
  let worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).host;
  context.on('page', page => page.on('pageerror', error => failures.push(error.message)));
  const options = await context.newPage();
  await options.goto(`chrome-extension://${id}/options.html`);
  await options.locator('#endpoint').fill(`${origin}/v1/chat/completions`);
  await options.locator('#model').fill('fixture-model');
  await options.locator('#apiKey').fill('local-test-only');
  await options.locator('#save').click();
  await options.waitForFunction(() => document.querySelector('#status').textContent.includes('已保存'));
  await options.locator('#test').click();
  await options.waitForFunction(() => document.querySelector('#status').textContent.includes('连接成功'));
  assert.equal(requests, 1);
  await options.screenshot({ path: 'test-results/options.png', fullPage: true });

  const page = await context.newPage(); await page.goto(`${origin}/fixture`);
  const tabId = await worker.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, `${origin}/fixture`);
  await worker.evaluate(async tabId => { await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] }); }, tabId);
  const send = (type, extra = {}) => worker.evaluate(async ({ tabId, type, extra }) => chrome.tabs.sendMessage(tabId, { type, ...extra }), { tabId, type, extra });
  await send('FT_PAGE_TOGGLE');
  await page.waitForFunction(() => document.querySelectorAll('[data-ft-owned="translation"]').length === 4);
  assert.equal(await page.locator('#first a').textContent(), 'original evidence');
  const before = requests;
  await page.evaluate(() => document.querySelector('#first').firstChild.textContent = 'A changed sentence must invalidate the earlier translation. ');
  await page.waitForFunction(() => document.querySelector('#first').nextElementSibling.textContent.includes('changed sentence'));
  assert.ok(requests > before);
  await page.evaluate(() => document.querySelector('#list-item').firstChild.textContent = 'An updated list item ');
  await page.waitForFunction(() => document.querySelector('#list-item [data-ft-owned]').textContent.includes('updated list item'));
  await page.screenshot({ path: 'test-results/webpage.png', fullPage: true });

  const leak = await worker.evaluate(async tabId => (await chrome.scripting.executeScript({ target: { tabId }, func: async () => { try { return await chrome.storage.local.get('settings'); } catch { return 'denied'; } } }))[0].result, tabId);
  assert.ok(leak === 'denied' || !leak?.settings, 'Content script must not read settings/key');
  const malicious = await worker.evaluate(async tabId => (await chrome.scripting.executeScript({ target: { tabId }, func: async () => chrome.runtime.sendMessage({ type: 'clearCache' }) }))[0].result, tabId);
  assert.equal(malicious.ok, false);
  await send('FT_PAGE_RESTORE');
  assert.equal(await page.locator('[data-ft-owned="translation"]').count(), 0);
  assert.equal(await page.locator('#first a').count(), 1);

  assert.equal((await send('FT_SUBTITLES_NATIVE')).ok, true);
  await page.waitForFunction(() => document.querySelector('[data-ft-owned="subtitles"]')?.shadowRoot.textContent.includes('演示译文：The result is uncertain.'));
  await page.screenshot({ path: 'test-results/subtitles.png', fullPage: true });
  await send('FT_SUBTITLES_STOP');
  const srt = '1\n00:00:00,125 --> 00:00:04,875\nImported subtitle.\n\n2\n00:00:02,500 --> 00:00:05,000\nOverlapping line.\n';
  assert.equal((await send('FT_SUBTITLES_IMPORT', { text: srt, format: 'srt' })).ok, true);
  await page.waitForFunction(() => document.querySelector('[data-ft-owned="toolbar"]')?.shadowRoot.textContent.includes('2 / 2'));
  const exported = await send('FT_SUBTITLES_EXPORT');
  assert.ok(exported.text.includes('00:00:00,125 --> 00:00:04,875'));
  assert.ok(exported.text.includes('演示译文：Imported subtitle.'));
  await send('FT_SUBTITLES_STOP');

  const reader = await context.newPage(); await reader.goto(`chrome-extension://${id}/reader.html`);
  const file = { name: 'fixture.pdf', mimeType: 'application/pdf', buffer: pdfFixture() };
  await reader.locator('#pdf-file').setInputFiles(file);
  await reader.waitForFunction(() => document.querySelector('#reader-status').textContent.includes('已提取'));
  assert.ok(await reader.locator('#pdf-canvas canvas').count());
  await reader.locator('#translate-page').click();
  await reader.waitForFunction(() => document.querySelector('#reader-status').textContent.includes('本次翻译已完成'));
  assert.ok((await reader.locator('.pdf-translation').first().textContent()).includes('演示译文'));
  await reader.screenshot({ path: 'test-results/pdf-reader.png', fullPage: true });
  await reader.locator('#next').click();
  await reader.waitForFunction(() => document.querySelector('#reader-status').textContent.includes('第 2 页已提取'));
  await reader.reload(); await reader.locator('#pdf-file').setInputFiles(file);
  await reader.waitForFunction(() => document.querySelector('#page-label').textContent === '2 / 2');
  await reader.waitForFunction(() => document.querySelector('#reader-status').textContent.includes('已提取'));
  await reader.locator('#previous').click();
  await reader.waitForFunction(() => document.querySelector('#reader-status').textContent.includes('第 1 页已提取'));
  const beforeCache = requests;
  await reader.locator('#translate-page').click();
  await reader.waitForFunction(() => document.querySelector('#reader-status').textContent.includes('本次翻译已完成'));
  assert.equal(requests, beforeCache, 'same PDF context should reuse cache');

  assert.ok(records.every(record => record.model === 'fixture-model'));
  assert.deepEqual(failures, []);
  const report = { passed: true, browser: context.browser()?.version(), requests, checks: ['settings-and-custom-endpoint', 'web-paragraphs-and-source-links', 'dynamic-text-and-list-mutations', 'content-script-cannot-read-key', 'untrusted-cache-clear-denied', 'restore-original', 'native-subtitles', 'SRT-import-export-timestamps', 'PDF-render-and-translate', 'PDF-resume-by-content-hash', 'PDF-cache'], realProviderTested: false, temporaryDirectory: temporary };
  await writeFile('test-results/e2e.json', JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2));
} catch (error) {
  await writeFile('test-results/e2e-failure.json', JSON.stringify({ error: error.message, failures, requests, temporaryDirectory: temporary }, null, 2));
  if (context) for (const [index, page] of context.pages().entries()) await page.screenshot({ path: `test-results/failure-${index}.png` }).catch(() => {});
  throw error;
} finally { await context?.close(); server.close(); }
