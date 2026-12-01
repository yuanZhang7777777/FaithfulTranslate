import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitText } from '../src/text';
test('long paragraphs remain complete and each request is bounded', () => {
  const text = ('A long sentence. ').repeat(1200).trim();
  const chunks = splitText(text);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(chunk => chunk.length <= 4500));
  assert.equal(chunks.join(' '), text);
});
test('unbroken input and Unicode are retained', () => {
  const input = '内容'.repeat(6000);
  assert.equal(splitText(input).join(''), input);
  assert.deepEqual(splitText('   '), []);
});
