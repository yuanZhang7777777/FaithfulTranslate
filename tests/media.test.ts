import assert from 'node:assert/strict';
import test from 'node:test';
import { parseSubtitles, serializeSubtitles } from '../src/subtitles';
import { extractPdfBlocks, type PdfTextItem } from '../src/pdf-layout';

test('SRT retains milliseconds, multiline text, overlaps and repeated text as separate cues', () => {
  const input = '\uFEFF1\r\n00:00:01,125 --> 00:00:03,005\r\nHello\r\nworld\r\n\r\n2\r\n00:00:02,000 --> 00:00:04,500\r\nHello\r\nworld\r\n';
  const cues = parseSubtitles(input);
  assert.equal(cues[0].start, 1.125);
  assert.equal(cues[0].end, 3.005);
  assert.equal(cues[0].text, 'Hello\nworld');
  assert.equal(cues[1].text, cues[0].text);
  assert.notEqual(cues[1].id, cues[0].id);
  assert.ok(cues[1].start < cues[0].end);
  const output = serializeSubtitles(cues, new Map([[cues[0].id, '你好\n世界']]));
  assert.match(output, /00:00:01,125 --> 00:00:03,005\nHello\nworld\n你好\n世界/);
  assert.equal(parseSubtitles(output)[1].text, 'Hello\nworld');
});

test('WebVTT allows identifiers, settings, short timestamps and markup, ignores metadata blocks', () => {
  const cues = parseSubtitles('WEBVTT\nKind: captions\n\nNOTE commentary\nignored\n\nSTYLE\n::cue { color: red; }\n\nintro\n00:01.001 --> 00:03.010 align:start position:10%\n<v Alice><b>A &amp; B</b> <00:01.500>hello</v>\nnext line\n\n00:00:03.000 --> 00:00:04.125\nAgain');
  assert.equal(cues.length, 2);
  assert.equal(cues[0].start, 1.001);
  assert.equal(cues[0].text, 'A & B hello\nnext line');
  assert.match(serializeSubtitles(cues), /00:00:04,125/);
});

test('invalid or empty subtitles fail explicitly', () => {
  for (const value of ['', 'WEBVTT\n\nNOTE no cues', '1\n00:60:00,000 --> 00:60:02,000\nx', '1\n00:00:04,000 --> 00:00:01,000\nx', '1\n00:00:00,000 --> 00:00:00,000\nx', '1\n00:00:00,000 --> 00:00:01,000\n<b></b>', 'not subtitles']) {
    assert.throws(() => parseSubtitles(value));
  }
  assert.throws(() => parseSubtitles('WEBVTT', 'xml'));
  assert.throws(() => serializeSubtitles([{ id: 'x', start: Number.NaN, end: 1, text: 'x' }]));
  assert.throws(() => serializeSubtitles([]));
});

test('extra blank separator lines and timestamp rounding round-trip safely', () => {
  const cues = parseSubtitles('1\n00:00:00,999 --> 00:00:01,001\nx\n\n\n\n2\n01:02:03,004 --> 01:02:05,006\ny');
  assert.equal(cues.length, 2);
  assert.equal(parseSubtitles(serializeSubtitles(cues))[1].start, 3723.004);
  assert.match(serializeSubtitles([{ id: 'a', start: 59.9996, end: 60.002, text: 'x' }]), /00:01:00,000 --> 00:01:00,002/);
});

function item(str: string, x: number, y: number, width = 80, height = 10): PdfTextItem {
  return { str, width, height, transform: [height, 0, 0, height, x, y] };
}

test('PDF joins glyph runs and wrapped lines, preserves paragraph gaps', () => {
  const blocks = extractPdfBlocks([
    item('Second paragraph', 40, 640), item('wrapped line.', 40, 686),
    item('world', 73, 700, 30), item('Hello', 40, 700, 30),
  ], 600);
  assert.deepEqual(blocks.map(block => block.text), ['Hello world\nwrapped line.', 'Second paragraph']);
});

test('PDF reads left column before right and keeps spanning heading before columns', () => {
  const blocks = extractPdfBlocks([
    item('Title spanning both columns', 160, 760, 280, 16),
    item('Right one', 330, 720, 220), item('Left two', 40, 706, 220),
    item('Left one', 40, 720, 220), item('Right two', 330, 706, 220),
  ], 600);
  assert.deepEqual(blocks.map(block => block.text), ['Title spanning both columns', 'Left one\nLeft two', 'Right one\nRight two']);
});

test('PDF scans produce no text; invalid items are ignored and oversized runs are split', () => {
  assert.deepEqual(extractPdfBlocks([], 600), []);
  assert.deepEqual(extractPdfBlocks([item(' ', 0, 0), item('bad', Number.NaN, 0)], 600), []);
  const text = 'a'.repeat(12001);
  const blocks = extractPdfBlocks([item(text, 30, 700, 300)], 600);
  assert.ok(blocks.every(block => block.text.length <= 6000));
  assert.equal(blocks.map(block => block.text).join(''), text);
});
