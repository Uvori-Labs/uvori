import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile, importUnsigned, normalize, simulate, transaction, verify } from '../dist/index.js';
import { baseline } from '../dist/compiler.js';
import { example } from '../dist/scenarios.js';
import { parseJson } from '../dist/commands.js';

test('Unknown rules, Token-2022, extra fields and signed drafts fail closed', () => {
  const { policy, draft } = example({ scenario: 'allowed' });
  assert.throws(() => compile({ ...policy, rules: [] }, draft));
  assert.throws(() => compile({ ...policy, rules: [...policy.rules, { kind: 'dailyLimit' }] }, draft));
  assert.throws(() => compile({ ...policy, ignoreErrors: true }, draft));
  assert.throws(() => compile(policy, { ...draft, signatures: [] }));
  policy.rules[0].asset.kind = 'token2022';
  assert.throws(() => compile(policy, draft));
  assert.throws(() => parseJson('{"amount":"1","\\u0061mount":"100"}'), /Duplicate/);
});

test('No float coercion, leading zeros, negatives or overflowing arithmetic', () => {
  const { policy, draft } = example({ scenario: 'allowed' });
  for (const bad of [1, -1, '01', '1.0', '-1', '1e2', '18446744073709551616', null]) {
    policy.rules[0].amount = bad;
    assert.throws(() => compile(policy, draft));
  }
  const asset = policy.rules[0].asset;
  assert.throws(
    () => transaction().minReceive(asset, '18446744073709551615', '1').compile(draft),
    /overflow/,
  );
  assert.throws(
    () => transaction().maxSpend(asset, '10', '5').minReceive(asset, '11', '1').compile(draft),
    /Conflicting/,
  );
});

test('Normalization preserves exact integers above Number.MAX_SAFE_INTEGER and intersects rules', () => {
  const { policy, draft } = example({ scenario: 'allowed' });
  const asset = policy.rules[0].asset;
  const builder = transaction()
    .maxSpend(asset, '9007199254740995', '1')
    .preserveBalance(asset, '5')
    .expiresAt('120')
    .expiresAt('100');
  const ir = normalize(builder.toJSON());
  assert.equal(ir.accounts[0].floor, 9007199254740994n);
  assert.equal(ir.deadline.slot, 100n);
  const result = builder.compile(draft);
  assert.ok(result.coverage.every((r) => r.instructions.length));
  assert.equal(result.steps.filter((s) => s.label === 'shield.slotDeadline').length, 1);
  assert.equal(result.steps.at(-1).phase, 'after');
});

test('Verify binds the entire approved draft and policy, not just presence of a guard', () => {
  const { policy, draft } = example({ scenario: 'spend' });
  const c = compile(policy, draft);
  assert.equal(verify(policy, draft, c.wire), true);
  assert.equal(verify(policy, draft, baseline(draft).wire), false);
  const altered = Buffer.from(c.wire, 'base64');
  altered[altered.length - 4] ^= 1;
  assert.equal(verify(policy, draft, altered.toString('base64')), false);
  assert.equal(verify(policy, draft, c.wire.slice(0, -1)), false);
  const signed = Buffer.from(c.wire, 'base64');
  signed[1] = 10;
  assert.throws(() => importUnsigned(signed.toString('base64'), '150'), /signed/);
  assert.equal(verify(policy, { ...draft, blockhash: draft.feePayer }, c.wire), false);
  policy.rules[0].amount = '1001';
  assert.equal(verify(policy, draft, c.wire), false);
});

test('ALT must be resolved and cannot supply guard targets', () => {
  const { policy, draft } = example({ scenario: 'allowed' });
  const table = { address: policy.rules[0].asset.mint, entries: [draft.instructions[0].accounts[1].address] };
  draft.lookupTables = [table];
  const c = compile(policy, draft);
  assert.throws(() => importUnsigned(c.wire, '150'));
  assert.equal(importUnsigned(c.wire, '150', [table]).version, 0);
  table.entries.push(policy.rules[0].asset.account);
  assert.throws(() => compile(policy, draft), /static/);
});

test('Oversize output and unrelated accounts rejected rather than weakening policy', () => {
  const { policy, draft } = example({ scenario: 'spend' });
  draft.instructions[0].data = Buffer.alloc(980).toString('base64');
  assert.throws(() => compile(policy, draft));
  draft.instructions[0].data = '';
  policy.rules[0].asset.account = policy.rules[0].asset.mint;
  assert.throws(() => compile(policy, draft), /not writable/);
});

test('Simulator issues only simulateTransaction, returns execution errors, rejects missing results', async (t) => {
  const { policy, draft } = example({ scenario: 'reserve' });
  const responses = [
    { result: { context: { slot: 105 }, value: { err: null, logs: [], unitsConsumed: 2000 } } },
    { result: { context: { slot: 106 }, value: { err: 'BlockhashNotFound', logs: null } } },
    { error: { code: 429 } },
  ];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { method, params } = JSON.parse(init.body);
    assert.equal(method, 'simulateTransaction');
    assert.equal(params[0], compile(policy, draft).wire);
    return Response.json(responses.shift());
  });
  assert.equal((await simulate(policy, draft, 'http://localhost')).ok, true);
  assert.equal((await simulate(policy, draft, 'http://localhost')).ok, false);
  await assert.rejects(simulate(policy, draft, 'http://localhost'), /RPC rejected/);
});
