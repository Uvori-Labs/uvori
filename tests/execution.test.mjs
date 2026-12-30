import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile, verify, importUnsigned, transaction } from '../dist/index.js';
import { example } from '../dist/scenarios.js';
import { executeLocal, runExample } from '../dist/sandbox.js';

const checks = {
  spend: 'lighthouse.token.Amount',
  receive: 'lighthouse.token.Amount',
  reserve: 'shield.balanceFloor',
  authority: 'lighthouse.token.Owner',
  delegate: 'lighthouse.token.Delegate',
  expiry: 'shield.slotDeadline',
};
for (const [scenario, check] of Object.entries(checks)) {
  test(`LiteSVM ${scenario}: unguarded commits, guarded fails at ${check}, fee retained`, async () => {
    const { normal, protected: run, failed, verdict } = await runExample({ scenario });
    assert.equal(normal.ok, true, normal.error);
    assert.notDeepEqual(
      [normal.after.source, normal.after.walletLamports],
      [normal.before.source, normal.before.walletLamports],
    );
    assert.equal(verdict, 'guard-failed', run.logs.join('\n'));
    assert.equal(failed.phase, scenario === 'expiry' ? 'before' : 'after');
    assert.equal(failed.label, check);
    assert.ok(run.cu > 0 && BigInt(run.fee) > 0n);
    assert.deepEqual(run.after, {
      ...run.before,
      payerLamports: String(BigInt(run.before.payerLamports) - BigInt(run.fee)),
    });
    assert.ok(run.logs.some((log) => log.includes(failed.program + ' failed')));
    if (scenario === 'receive') {
      assert.equal(normal.after.source.amount, '2080');
      assert.equal(normal.after.walletLamports, '1900000000');
    }
  });
}

for (const [scenario, amount, limit] of [
  ['spend', '100', '100'],
  ['receive', '100', '100'],
  ['reserve', '1000000000', '1000000000'],
  ['expiry', '100', '100'],
])
  test(`Inclusive ${scenario} boundary`, async () => {
    const result = await runExample({ scenario, amount, limit });
    assert.equal(result.verdict, 'passed', result.protected.logs.join('\n'));
    assert.deepEqual(result.protected.after, result.normal.after);
  });

test('A body failure is not attributed to a guard', async () => {
  const r = await runExample({ scenario: 'spend', amount: '2001' });
  assert.equal(r.normal.ok, false);
  assert.equal(r.verdict, 'execution-error');
  assert.equal(r.failed.phase, 'operation');
});

test('Preconditions reject stale or misbound accounts before executing the transfer', async () => {
  const { draft, policy } = example({ scenario: 'allowed' });
  const asset = policy.rules[0].asset;
  const cases = [
    transaction().maxSpend(asset, '2100', '500'),
    transaction().maxSpend({ ...asset, mint: draft.feePayer }, '2000', '500'),
    transaction().preserveAuthority({ ...asset, owner: draft.feePayer }),
    transaction().preserveAuthority(asset, draft.feePayer, '10'),
    transaction().preserveAuthority(asset, null, '0', draft.feePayer),
    transaction().maxSpend({ kind: 'sol', account: asset.account }, '2000', '500'),
  ].map((p) => p.compile(draft));
  const runs = await executeLocal(cases.map((c) => c.wire));
  for (const [i, run] of runs.entries()) {
    assert.equal(run.ok, false);
    assert.equal(cases[i].steps[run.failedInstruction].phase, 'before');
    assert.deepEqual(run.after.source, run.before.source);
  }
});

for (const version of ['legacy', 0, 1])
  test(`Round-trip and execute version ${version}`, async () => {
    const { draft, policy } = example({ scenario: 'allowed' });
    draft.version = version;
    const c = compile(policy, draft);
    assert.equal(verify(policy, draft, c.wire), true);
    assert.equal(importUnsigned(c.wire, '150').version, version);
    const [run] = await executeLocal([c.wire]);
    assert.equal(run.ok, true, run.error);
    assert.equal(run.bytes, c.bytes);
    assert.equal(run.after.source.amount, '1900');
  });
