import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const { outputFiles } = await build({ entryPoints: ['src/content.ts'], bundle: true, write: false, format: 'iife', target: 'chrome154' });
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
await context.route('**/*', route => route.abort());
const errors = [];
const checks = [];

async function fixture(html) {
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.setContent(html);
  await page.evaluate(() => {
    window.ftTest = { requests: [], pending: [], listener: undefined };
    window.chrome = { runtime: {
      id: 'isolated-content-test',
      onMessage: { addListener(listener) { window.ftTest.listener = listener; } },
      sendMessage(message) {
        window.ftTest.requests.push(message);
        const result = { ok: true, result: { cached: false, segments: message.request.segments.map(segment => ({
          id: segment.id, text: `TRANSLATED ${segment.text}`,
        })) } };
        return new Promise((resolve, reject) => window.ftTest.pending.push({
          resolve: () => resolve(result), reject: () => reject(new Error('Fixture network failure')),
        }));
      },
    } };
    window.ftTest.send = type => new Promise(resolve => window.ftTest.listener({ type }, { id: chrome.runtime.id }, resolve));
  });
  await page.addScriptTag({ content: outputFiles[0].text });
  return page;
}

async function send(page, type) {
  const response = await page.evaluate(type => window.ftTest.send(type), type);
  assert.equal(response.ok, true);
  return response;
}

try {
  const paused = await fixture('<p id="source">A paragraph whose first request will fail.</p>');
  await send(paused, 'FT_PAGE_TOGGLE');
  await paused.waitForFunction(() => window.ftTest.requests.length === 1);
  await send(paused, 'FT_PAGE_TOGGLE');
  await paused.evaluate(() => window.ftTest.pending[0].reject());
  await send(paused, 'FT_PAGE_TOGGLE');
  await paused.waitForFunction(() => window.ftTest.requests.length === 2);
  await paused.evaluate(() => window.ftTest.pending[1].resolve());
  await paused.waitForFunction(() => document.querySelector('[data-ft-owned="translation"]')?.textContent === 'TRANSLATED A paragraph whose first request will fail.');
  assert.equal(await paused.locator('[data-ft-owned="translation"]').count(), 1);
  assert.equal(await paused.locator('#source').textContent(), 'A paragraph whose first request will fail.');
  checks.push('paused-request-rejection-can-resume');
  await paused.close();

  const emptied = await fixture('<p id="source">Original visible paragraph.</p>');
  await send(emptied, 'FT_PAGE_TOGGLE');
  await emptied.waitForFunction(() => window.ftTest.requests.length === 1);
  await emptied.evaluate(() => window.ftTest.pending[0].resolve());
  await emptied.waitForFunction(() => document.querySelector('[data-ft-owned="translation"]'));
  await emptied.evaluate(() => { document.querySelector('#source').textContent = ''; });
  await emptied.waitForFunction(() => document.querySelectorAll('[data-ft-owned="translation"]').length === 0);
  await emptied.evaluate(() => { document.querySelector('#source').textContent = 'The emptied block has new content.'; });
  await emptied.waitForFunction(() => window.ftTest.requests.length === 2);
  await emptied.evaluate(() => window.ftTest.pending[1].resolve());
  await emptied.waitForFunction(() => document.querySelector('[data-ft-owned="translation"]')?.textContent === 'TRANSLATED The emptied block has new content.');
  checks.push('emptied-block-cleans-output-and-can-be-observed-again');
  await emptied.close();

  const captions = await fixture('<video width="640" height="300"></video>');
  // Freeze interval time to inspect a stale response before the next native-track polling tick.
  const instant = new Date('2026-01-01T00:00:00Z');
  await captions.clock.install({ time: instant });
  await captions.clock.pauseAt(instant);
  await captions.evaluate(() => {
    const track = document.querySelector('video').addTextTrack('subtitles', 'English', 'en');
    track.mode = 'hidden';
    window.ftTest.cue = new VTTCue(0, 10, 'Original caption');
    track.addCue(window.ftTest.cue);
  });
  await send(captions, 'FT_SUBTITLES_NATIVE');
  assert.equal(await captions.evaluate(() => window.ftTest.requests.length), 1);
  await captions.evaluate(() => window.ftTest.pending[0].resolve());
  await captions.clock.runFor(300);
  assert.equal(await captions.evaluate(() => document.querySelector('[data-ft-owned="subtitles"]').shadowRoot.querySelectorAll('div')[1].textContent), 'TRANSLATED Original caption');

  await captions.evaluate(() => { window.ftTest.cue.text = 'Corrected caption'; });
  await captions.clock.runFor(300);
  assert.equal(await captions.evaluate(() => window.ftTest.requests.length), 2);
  assert.equal(await captions.evaluate(() => document.querySelector('[data-ft-owned="subtitles"]').shadowRoot.querySelectorAll('div')[1].textContent), '正在翻译…');
  assert.equal(await captions.evaluate(() => window.ftTest.requests[1].request.segments[0].text), 'Corrected caption');

  await captions.evaluate(() => {
    window.ftTest.cue.text = 'Final corrected caption';
    window.ftTest.pending[1].resolve();
  });
  const staleExport = await send(captions, 'FT_SUBTITLES_EXPORT');
  assert.ok(staleExport.text.includes('Final corrected caption'));
  assert.equal(staleExport.text.includes('TRANSLATED'), false, 'A response for the previous source text must not be committed');
  await captions.clock.runFor(300);
  assert.equal(await captions.evaluate(() => window.ftTest.requests.length), 3);
  assert.equal(await captions.evaluate(() => window.ftTest.requests[2].request.segments[0].text), 'Final corrected caption');
  await captions.evaluate(() => window.ftTest.pending[2].resolve());
  await captions.clock.runFor(300);
  assert.equal(await captions.evaluate(() => document.querySelector('[data-ft-owned="subtitles"]').shadowRoot.querySelectorAll('div')[1].textContent), 'TRANSLATED Final corrected caption');
  const correctedExport = await send(captions, 'FT_SUBTITLES_EXPORT');
  assert.ok(correctedExport.text.includes('00:00:00,000 --> 00:00:10,000'));
  assert.ok(correctedExport.text.includes('TRANSLATED Final corrected caption'));
  checks.push('native-cue-correction-invalidates-cache-and-rejects-stale-response');
  await captions.clock.resume();
  await captions.close();

  const privateText = await fixture(`<p>Visible source
    <span hidden>PRIVATE_HIDDEN</span>
    <span style="display:none"><span>PRIVATE_DISPLAY</span></span>
    <span style="visibility:hidden">PRIVATE_VISIBILITY<span style="visibility:visible">restored visibility</span></span>
    <span style="display:contents">display contents works</span>.</p>
    <p>Visible context <span hidden>PRIVATE_CONTEXT</span><span style="display:none">PRIVATE_CONTEXT_DISPLAY</span>.</p>`);
  await send(privateText, 'FT_PAGE_TOGGLE');
  await privateText.waitForFunction(() => window.ftTest.requests.length === 1);
  const captured = await privateText.evaluate(() => window.ftTest.requests[0].request);
  assert.equal(JSON.stringify(captured).includes('PRIVATE_'), false, 'Hidden source or context must never enter an API request');
  assert.ok(captured.segments[0].text.includes('display contents works'));
  assert.ok(captured.segments[0].text.includes('restored visibility'));
  assert.ok(captured.context.includes('Visible context'));
  checks.push('hidden-inline-source-and-context-are-excluded-with-display-contents-retained');
  await privateText.close();

  const revealed = await fixture('<p id="source" hidden>This paragraph becomes visible without adding nodes.</p>');
  await send(revealed, 'FT_PAGE_TOGGLE');
  assert.equal(await revealed.evaluate(() => window.ftTest.requests.length), 0);
  await revealed.evaluate(() => { document.querySelector('#source').hidden = false; });
  await revealed.waitForFunction(() => window.ftTest.requests.length === 1);
  await revealed.evaluate(() => window.ftTest.pending[0].resolve());
  await revealed.waitForFunction(() => document.querySelector('[data-ft-owned="translation"]'));
  await revealed.evaluate(() => { document.querySelector('#source').hidden = true; });
  await revealed.waitForFunction(() => document.querySelectorAll('[data-ft-owned="translation"]').length === 0);
  checks.push('visibility-attribute-changes-discover-and-remove-translations');
  await revealed.close();

  const rebuilt = await fixture('<ul><li id="source">Same original list text.</li></ul>');
  await send(rebuilt, 'FT_PAGE_TOGGLE');
  await rebuilt.waitForFunction(() => window.ftTest.requests.length === 1);
  await rebuilt.evaluate(() => window.ftTest.pending[0].resolve());
  await rebuilt.waitForFunction(() => document.querySelector('#source [data-ft-owned="translation"]'));
  await rebuilt.evaluate(() => { document.querySelector('#source').textContent = 'Same original list text.'; });
  await rebuilt.waitForFunction(() => window.ftTest.requests.length === 2);
  await rebuilt.evaluate(() => window.ftTest.pending[1].resolve());
  await rebuilt.waitForFunction(() => document.querySelector('#source [data-ft-owned="translation"]'));
  await rebuilt.evaluate(() => document.querySelector('#source [data-ft-owned="translation"]').remove());
  await rebuilt.waitForFunction(() => window.ftTest.requests.length === 3);
  await rebuilt.evaluate(() => window.ftTest.pending[2].resolve());
  await rebuilt.waitForFunction(() => document.querySelector('#source [data-ft-owned="translation"]')?.textContent === 'TRANSLATED Same original list text.');
  assert.equal(await rebuilt.locator('[data-ft-owned="translation"]').count(), 1);
  assert.deepEqual(await rebuilt.evaluate(() => window.ftTest.requests.map(message => message.request.segments[0].text)), Array(3).fill('Same original list text.'));
  checks.push('same-source-DOM-rebuild-and-owned-output-removal-are-repaired');
  await rebuilt.close();

  assert.deepEqual(errors, []);
  const report = { passed: true, browser: browser.version(), checks, network: 'blocked; chrome.runtime stub only', realProviderTested: false };
  await mkdir('test-results', { recursive: true });
  await writeFile('test-results/content-regression.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally { await browser.close(); }
