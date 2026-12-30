import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verify, TOKEN } from '@uvori/sdk';
import { fromJupiterBuild } from '@uvori/sdk/jupiter';
import intent from '../examples/jupiter.json' with { type: 'json' };

// Static route_v2 header and reduced account list for compiler tests. Not an executable DEX fixture.
function quote() {
  const { taker, inputMint, outputMint, amount, slippageBps } = intent;
  const programId = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
  const accounts = [
    taker,
    'HAVBuXWTeBuLPzkPrDYhmc4CkFB7xCRLLhEeBHpccn5W',
    'ASZ2TDDNJG2n42TxAezqNNzwWipykHrENDKMCoLKgzup',
    inputMint,
    outputMint,
    TOKEN,
    TOKEN,
    programId,
    'D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf',
    programId,
    'dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n',
  ].map((pubkey, i) => ({ pubkey, isSigner: i === 0, isWritable: i === 1 || i === 2 }));
  return {
    inputMint,
    outputMint,
    inAmount: amount,
    slippageBps,
    swapMode: 'ExactIn',
    transactionVersion: 1,
    outAmount: '6000272',
    otherAmountThreshold: '5970271',
    addressesByLookupTableAddress: {},
    setupInstructions: [],
    computeBudgetInstructions: [],
    otherInstructions: [],
    cleanupInstruction: null,
    tipInstruction: null,
    blockhashWithMetadata: { blockhash: Array(32).fill(12), lastValidBlockHeight: 3456 },
    swapInstruction: {
      programId,
      accounts,
      data: 'u2T6zDHErxQA4fUFAAAAAJCOWwAAAAAAMgAAAAAAAQAAANIAAAAAECcAAQ==',
    },
  };
}

test('Jupiter v2: net receipt, authority checks, higher of quote and user floors, unsigned v1', async () => {
  const { draft, policy, plan, minimumOut, executed } = await fromJupiterBuild(
    { ...intent, outputBefore: '50' },
    quote(),
  );
  assert.equal(minimumOut, '5970271');
  assert.equal(plan.constraints[1].floor, '5970321');
  assert.equal(plan.coverage.filter((c) => c.kind === 'preserveAuthority').length, 2);
  assert.deepEqual(plan.signers, [intent.taker]);
  assert.equal(plan.version, 1);
  assert.equal(executed, false);
  assert.ok(verify(policy, draft, plan.wire));
  assert.equal((await fromJupiterBuild({ ...intent, minReceive: '6000000' }, quote())).minimumOut, '6000000');
  await assert.rejects(fromJupiterBuild({ ...intent, minReceive: '6000273' }, quote()), /threshold/);
});

test('Jupiter v2: reject unsupported operations and mismatches between intent, quote and wire header', async () => {
  for (const mutate of [
    (q) => (q.inAmount = '101'),
    (q) => (q.otherAmountThreshold = '1'),
    (q) => q.slippageBps++,
    (q) => q.otherInstructions.push(q.swapInstruction),
    (q) => q.setupInstructions.push(q.swapInstruction),
    (q) => q.computeBudgetInstructions.push(q.swapInstruction),
    (q) => (q.tipInstruction = q.swapInstruction),
    (q) => (q.swapInstruction.programId = TOKEN),
    (q) => (q.swapInstruction.accounts[2].pubkey = intent.taker),
    (q) => (q.swapInstruction.accounts[10].isSigner = true),
    ...[0, 8, 16, 24, 26, 28].map((index) => (q) => {
      const data = Buffer.from(q.swapInstruction.data, 'base64');
      data[index] ^= 1;
      q.swapInstruction.data = data.toString('base64');
    }),
  ]) {
    const q = quote();
    mutate(q);
    await assert.rejects(fromJupiterBuild(intent, q));
  }
});
