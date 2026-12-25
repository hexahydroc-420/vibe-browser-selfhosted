import test from 'node:test';
import assert from 'node:assert/strict';
import { actionSequenceSchema, validateSequence } from '../src/action-sequence-policy.js';

const UUID_UPPER = '12345678-ABCD-4123-8ABC-123456789DEF';
const UUID_LOWER = UUID_UPPER.toLowerCase();

test('validates and normalizes valid sequences (default timeoutMs and lowercase UUID)', () => {
  const out = validateSequence({
    tabId: 1,
    operationId: UUID_UPPER,
    execute: true,
    steps: [
      { action: 'fill', target: 'Search', value: 'query text' },
      { action: 'click', target: 'Submit' },
      { action: 'assert_text', text: 'Results' },
    ],
  });
  assert.equal(out.operationId, UUID_LOWER);
  assert.equal(out.timeoutMs, 5000);
  assert.equal(out.tabId, 1);
  assert.equal(out.execute, true);
  assert.equal(out.steps.length, 3);
});

test('preserves explicit timeoutMs bounds (500..15000) and waitForText', () => {
  for (const ms of [500, 15000]) {
    const out = validateSequence({
      tabId: 42,
      operationId: UUID_LOWER,
      execute: true,
      timeoutMs: ms,
      waitForText: 'Done',
      steps: [{ action: 'click', target: 'Apply' }],
    });
    assert.equal(out.timeoutMs, ms);
    assert.equal(out.waitForText, 'Done');
  }
  for (const badMs of [499, 15001, 500.5, NaN, '5000']) {
    assert.throws(() => validateSequence({
      tabId: 1,
      operationId: UUID_LOWER,
      execute: true,
      timeoutMs: badMs,
      steps: [{ action: 'assert_text', text: 'ok' }],
    }));
  }
});

test('rejects invalid top-level fields, execute!=true, bad tabId, bad UUID, or extra keys', () => {
  const base = { tabId: 1, operationId: UUID_LOWER, execute: true, steps: [{ action: 'assert_text', text: 'ok' }] };
  assert.throws(() => validateSequence(null));
  assert.throws(() => validateSequence([]));
  assert.throws(() => validateSequence({ ...base, extra: 1 }));
  assert.throws(() => validateSequence({ ...base, tabId: 0 }));
  assert.throws(() => validateSequence({ ...base, tabId: 1.5 }));
  assert.throws(() => validateSequence({ ...base, execute: false }));
  assert.throws(() => validateSequence({ ...base, operationId: 'not-a-uuid' }));
  assert.throws(() => validateSequence({ ...base, operationId: '00000000-0000-0000-0000-000000000000' }));
  assert.throws(() => validateSequence({ ...base, waitForText: '   ' }));
  assert.throws(() => validateSequence({ ...base, waitForText: 'x'.repeat(201) }));
  assert.throws(() => validateSequence({ ...base, waitForText: 'ok\x00' }));
  assert.throws(() => validateSequence({ ...base, steps: [] }));
  assert.throws(() => validateSequence({ ...base, steps: Array.from({ length: 9 }, () => ({ action: 'assert_text', text: 'a' })) }));
});

test('enforces step field exactness, click finality, post-click assertion, and control-char blocking', () => {
  const mk = (steps, extra = {}) => ({ tabId: 1, operationId: UUID_LOWER, execute: true, steps, ...extra });
  // Unknown action or bad field combos
  assert.throws(() => validateSequence(mk([null])));
  assert.throws(() => validateSequence(mk([[]])));
  assert.throws(() => validateSequence(mk([{ action: 'hover', target: 'x' }])));
  assert.throws(() => validateSequence(mk([{ action: 'fill', target: 'Q' }])));
  assert.throws(() => validateSequence(mk([{ action: 'fill', target: 'Q', value: 'v', extra: 1 }])));
  assert.throws(() => validateSequence(mk([{ action: 'click', target: 'B', value: 'v' }])));
  assert.throws(() => validateSequence(mk([{ action: 'assert_text', text: 'ok', target: 'x' }])));
  // Target/text/value bounds & control chars
  assert.throws(() => validateSequence(mk([{ action: 'assert_text', text: '  ' }])));
  assert.throws(() => validateSequence(mk([{ action: 'assert_text', text: 'a'.repeat(201) }])));
  assert.throws(() => validateSequence(mk([{ action: 'fill', target: ' ', value: 'x' }])));
  assert.throws(() => validateSequence(mk([{ action: 'fill', target: 'Q', value: 123 }])));
  assert.throws(() => validateSequence(mk([{ action: 'fill', target: 'Q', value: 'a'.repeat(1001) }])));
  assert.throws(() => validateSequence(mk([{ action: 'fill', target: 'Q', value: 'bad\x07bell' }])));
  // Tabs/newlines allowed in fill value (0x09, 0x0a, 0x0d are outside forbidden control range)
  assert.equal(validateSequence(mk([{ action: 'fill', target: 'Notes', value: 'line1\n\tline2' }])).steps[0].value, 'line1\n\tline2');
  // Click must be final mutation
  assert.throws(() => validateSequence(mk([{ action: 'click', target: 'Go' }, { action: 'fill', target: 'Q', value: 'x' }], { waitForText: 'Done' })));
  assert.throws(() => validateSequence(mk([{ action: 'click', target: 'Go' }, { action: 'click', target: 'Go2' }], { waitForText: 'Done' })));
  // Click requires post-click assertion OR waitForText
  assert.throws(() => validateSequence(mk([{ action: 'assert_text', text: 'Before' }, { action: 'click', target: 'Go' }])));
  assert.equal(validateSequence(mk([{ action: 'assert_text', text: 'Before' }, { action: 'click', target: 'Go' }, { action: 'assert_text', text: 'After' }])).steps.length, 3);
  assert.equal(actionSequenceSchema.name, 'research_action_sequence');
});
