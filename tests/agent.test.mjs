import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { Actions, createEd25519AuthorityInfo, getCreateSwigInstruction } from '@swig-wallet/kit';
import { addAgentRole, openAgentSession, planAgentPayment, revokeAgentRole } from '@uvori/sdk/agent';
import { example } from '../dist/scenarios.js';
import { baseline } from '../dist/compiler.js';

test('Swig v2: owner grant, session, transfer, cumulative allowance, destination, expiry and revocation', async () => {
  const { instructions, ...env } = example({ scenario: 'reserve' }).draft;
  const [owner, issuer] = instructions[0].accounts.map((a) => a.address);
  const sessionKey = '2KW2XRd9kwqet15Aha2oK3tYvd3nWbTFH1MBiRAv1BE1';
  const recipient = 'J2xccRtuG43drESLYznHhLhQkLTdfepcKYbiQ9BsJVaf';
  const grant = { issuer, recipient, totalLamports: '10000000', durationSlots: '20' };
  const create = await getCreateSwigInstruction({
    payer: env.feePayer,
    id: new Uint8Array(32).fill(11),
    actions: Actions.set().all().get(),
    authorityInfo: createEd25519AuthorityInfo(owner),
  });
  const addresses = [create.accounts[0].address, create.accounts[2].address, recipient];
  const steps = [];
  function run(wire, ok = true, slot = 100) {
    const step = { wire, slot };
    const output = JSON.parse(
      execFileSync(
        process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python',
        ['-I', 'tests/swig_vm.py'],
        { input: JSON.stringify({ steps: [...steps, step], addresses }), encoding: 'utf8' },
      ),
    );
    assert.equal(output.ok, ok, JSON.stringify(output));
    if (ok) steps.push(step);
    else assert.match(output.logs.join('\n'), /Program swig\w+ failed/);
    return output;
  }
  const send = (draft) => run(baseline(draft).wire);
  const { version, ...frame } = env;
  let state = send({
    ...env,
    instructions: [
      {
        program: create.programAddress,
        accounts: create.accounts,
        data: Buffer.from(create.data).toString('base64'),
      },
    ],
  });
  state = send(await addAgentRole({ ...frame, account: state.account, adminRole: 0, grant }));
  const session = { ...frame, grant, sessionKey, role: 1 };
  state = send(await openAgentSession({ ...session, account: state.account }));
  const payment = {
    ...session,
    account: state.account,
    walletBalance: state.walletBalance,
    currentSlot: '100',
    amount: '6000000',
    maxPerTransfer: '6500000',
    reserve: '50000000',
  };
  await assert.rejects(planAgentPayment({ ...payment, amount: '6600000' }), /allowance/);
  await assert.rejects(planAgentPayment({ ...payment, reserve: '95000000' }), /reserve/);
  await assert.rejects(planAgentPayment({ ...payment, grant: { ...grant, recipient: owner } }), /restricted/);
  await assert.rejects(planAgentPayment({ ...payment, sessionKey: owner }), /independent/);
  await assert.rejects(planAgentPayment({ ...payment, currentSlot: '120' }), /expired/);
  await assert.rejects(planAgentPayment({ ...payment, account: { ...state.account, owner } }));
  const first = await planAgentPayment(payment);
  // Exercise Swig itself without relying on UVORI's outer checks.
  assert.equal(run(baseline(first.draft).wire).walletBalance, '94000000');
  steps.pop(); // Independent branch at the same pre-payment snapshot.
  const wrong = structuredClone(first.draft);
  const target = wrong.instructions.flatMap((ix) => ix.accounts).find((a) => a.address === recipient);
  target.address = '5Z6Ay5NEcbg3xhopc522sBCRXQujkTiuDRnHGfQdcnSf';
  assert.equal(run(baseline(wrong).wire, false).walletBalance, '100000000');
  const expired = run(baseline(first.draft).wire, false, 121);
  assert.equal(expired.walletBalance, '100000000');
  state = run(first.plan.wire);
  assert.equal(state.walletBalance, '94000000');
  assert.equal(state.recipient, 7000000);
  const second = { ...payment, account: state.account, walletBalance: state.walletBalance };
  await assert.rejects(planAgentPayment(second), /allowance/);
  assert.equal(run(baseline(first.draft).wire, false).walletBalance, '94000000');
  const final = await planAgentPayment({ ...second, amount: '4000000' });
  assert.equal(final.remainingBefore, '4000000');
  assert.equal(run(final.plan.wire).walletBalance, '90000000');
  steps.pop();
  send(await revokeAgentRole({ ...frame, account: state.account, adminRole: 0, role: 1 }));
  assert.equal(run(baseline(final.draft).wire, false).walletBalance, '94000000');
});
