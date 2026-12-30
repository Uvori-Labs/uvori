import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile, verify, transaction } from '../dist/index.js';
import { example } from '../dist/scenarios.js';
import { executeLocal } from '../dist/sandbox.js';

test('Registry reserve and authority templates match the executed scenarios', () => {
  for (const [file, scenario] of [
    ['sol-reserve', 'reserve'],
    ['spl-authority', 'delegate'],
  ]) {
    const policy = JSON.parse(readFileSync(new URL(`../policies/v1/${file}.json`, import.meta.url)));
    assert.deepEqual(policy, example({ scenario }).policy);
  }
});

test('Versioned settlement policy rolls back both legs and allows exact minimum', async () => {
  const policy = JSON.parse(readFileSync(new URL('../policies/v1/settlement.json', import.meta.url)));
  const { draft } = example({ scenario: 'receive', amount: '99' });
  const exact = example({ scenario: 'receive', amount: '100' }).draft;
  const denied = compile(policy, draft);
  const accepted = compile(policy, exact);
  assert.equal(verify(policy, draft, accepted.wire), false);
  assert.equal(denied.constraints[1].floor, '2100');
  assert.ok(accepted.bytes <= 1050);
  const [a, b] = await executeLocal([denied.wire, accepted.wire]);
  assert.equal(a.ok, false);
  assert.equal(a.after.walletLamports, '2000000000');
  assert.equal(a.after.source.amount, '2000');
  assert.equal(b.ok, true);
  assert.equal(b.after.walletLamports, '1900000000');
  assert.equal(b.after.source.amount, '2100');
  assert.ok(b.cu < 30000);
});

test('SOL receipt and net spend are enforced separately on two system accounts', async () => {
  const { draft } = example({ scenario: 'reserve', amount: '1000000' });
  const [sender, recipient] = draft.instructions[0].accounts;
  const plan = (spend, receive) =>
    transaction()
      .maxSpend({ kind: 'sol', account: sender.address }, '2000000000', spend)
      .minReceive({ kind: 'sol', account: recipient.address }, '2000000000', receive)
      .compile(draft);
  const results = await executeLocal([
    plan('1000000', '1000000').wire,
    plan('999999', '1000000').wire,
    plan('1000000', '1000001').wire,
  ]);
  assert.deepEqual(
    results.map((r) => r.ok),
    [true, false, false],
  );
});

test('No nonce-message rewrite and no actions appended after approval', () => {
  const { draft, policy } = example({ scenario: 'reserve' });
  const approved = compile(policy, draft);
  draft.instructions.push(draft.instructions[0]);
  assert.equal(verify(policy, draft, approved.wire), false);
  draft.instructions[0].data = 'BAAAAA==';
  assert.throws(() => compile(policy, draft), /nonce/);
});
