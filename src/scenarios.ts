import { getAddressEncoder, address } from '@solana/kit';
import { z } from 'zod';
import { SYSTEM, TOKEN, transaction, type Draft, type TokenAsset } from './index.js';
import { units } from './policy.js';

const payer = 'AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9';
const wallet = '9hSR6S7WPtxmTojgo6GG3k4yDPecgJY292j7xrsUGWBu';
const pool = 'GyGKxMyg1p9SsHfm15MkNUu1u9TN2JtTspcdmrtGUdse';
const source = 'EdmxWPmx2WH6WgFfTdu9xfkYf3k1g5wD1zccTVySEEh1';
const destination = '8SFqwqnq4whPhs8icwHA2hQg3hUoN1qrCLK1SBx3WKwe';
const mint = 'AKkzLhjhyFtM9j7WAhbaqYpFe49cXeJBg2kzLRC2PnNa';
const other = 'GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB';
const token: TokenAsset = { kind: 'spl', account: source, mint, owner: wallet };
const sol = { kind: 'sol' as const, account: wallet };
const amountData = (prefix: number[], n: string) => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(BigInt(n));
  return Buffer.concat([Buffer.from(prefix), bytes]).toString('base64');
};
type Ix = Draft['instructions'][number];
function transfer(n: string, receive = false): Ix {
  return {
    program: TOKEN,
    data: amountData([3], n),
    accounts: [
      { address: receive ? destination : source, role: 1 },
      { address: receive ? source : destination, role: 1 },
      { address: receive ? pool : wallet, role: 2 },
    ],
  };
}
function sendSol(n: string): Ix {
  return {
    program: SYSTEM,
    data: amountData([2, 0, 0, 0], n),
    accounts: [
      { address: wallet, role: 3 },
      { address: pool, role: 1 },
    ],
  };
}

export const scenarios = [
  'spend',
  'receive',
  'reserve',
  'authority',
  'delegate',
  'expiry',
  'allowed',
] as const;
export const scenarioSchema = z.strictObject({
  scenario: z.enum(scenarios),
  amount: units.optional(),
  limit: units.optional(),
});

export function example(options: unknown) {
  const { scenario, amount, limit } = scenarioSchema.parse(options);
  const draft: Draft = {
    version: 0,
    feePayer: payer,
    blockhash: 'CmpNeggWJ4JaWJeJ8YKN1Zypmk7uvQq3PECGUCAEMbky',
    lastValidBlockHeight: '150',
    instructions: [],
  };
  const builder = transaction();
  switch (scenario) {
    case 'allowed':
    case 'spend':
      draft.instructions.push(transfer(amount ?? (scenario === 'allowed' ? '100' : '1000')));
      builder.maxSpend(token, '2000', limit ?? '100').preserveAuthority(token);
      break;
    case 'receive':
      // A two-leg settlement, not a quote or a live DEX route.
      draft.instructions.push(sendSol('100000000'), transfer(amount ?? '80', true));
      builder.maxSpend(sol, '2000000000', '100000000').minReceive(token, '2000', limit ?? '100');
      break;
    case 'reserve':
      draft.instructions.push(sendSol(amount ?? '1200000000'));
      builder.preserveBalance(sol, limit ?? '1000000000');
      break;
    case 'expiry':
      draft.instructions.push(transfer(amount ?? '100'));
      builder.expiresAt(limit ?? '99');
      break;
    case 'delegate':
    case 'authority':
      if (limit !== undefined || amount !== undefined) throw Error('This scenario takes no amounts');
      draft.instructions.push(
        scenario === 'delegate'
          ? {
              program: TOKEN,
              data: amountData([4], '50'),
              accounts: [
                { address: source, role: 1 },
                { address: other, role: 0 },
                { address: wallet, role: 2 },
              ],
            }
          : {
              program: TOKEN,
              data: Buffer.concat([
                Buffer.from([6, 2, 1]),
                Buffer.from(getAddressEncoder().encode(address(other))),
              ]).toString('base64'),
              accounts: [
                { address: source, role: 1 },
                { address: wallet, role: 2 },
              ],
            },
      );
      builder.preserveAuthority(token);
      break;
  }
  return { policy: builder.toJSON(), draft };
}
