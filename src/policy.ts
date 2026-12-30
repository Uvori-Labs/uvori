import { isAddress } from '@solana/kit';
import { z } from 'zod';

export const U64_MAX = (1n << 64n) - 1n;
export const units = z
  .string()
  .max(20)
  .regex(/^(0|[1-9]\d{0,19})$/)
  .refine((s) => /^\d{1,20}$/.test(s) && BigInt(s) <= U64_MAX, 'Expected unsigned u64 string');
export const key = z
  .string()
  .min(32)
  .max(44)
  .refine((s): boolean => isAddress(s), 'Invalid Solana address');
const spl = z.strictObject({ kind: z.literal('spl'), account: key, mint: key, owner: key });
const asset = z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('sol'), account: key }), spl]);
const rule = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('maxSpend'), asset, before: units, amount: units }),
  z.strictObject({ kind: z.literal('minReceive'), asset, before: units, amount: units }),
  z.strictObject({ kind: z.literal('preserveBalance'), asset, amount: units }),
  z.strictObject({
    kind: z.literal('preserveAuthority'),
    asset: spl,
    delegate: key.nullable(),
    delegatedAmount: units,
    closeAuthority: key.nullable(),
  }),
  z.strictObject({ kind: z.literal('expiresAt'), slot: units }),
]);
export const policySchema = z.strictObject({ version: z.literal(1), rules: z.array(rule).min(1).max(24) });
export type Policy = z.infer<typeof policySchema>;
export type Rule = z.infer<typeof rule>;
export type Asset = z.infer<typeof asset>;
export type TokenAsset = z.infer<typeof spl>;

const instruction = z.strictObject({
  program: key,
  accounts: z.array(z.strictObject({ address: key, role: z.literal([0, 1, 2, 3]) })).max(64),
  data: z.string().max(5500).base64(),
});
export const draftSchema = z.strictObject({
  version: z.union([z.literal('legacy'), z.literal(0), z.literal(1)]),
  feePayer: key,
  blockhash: key,
  lastValidBlockHeight: units,
  instructions: z.array(instruction).min(1).max(64),
  lookupTables: z
    .array(z.strictObject({ address: key, entries: z.array(key).max(256) }))
    .max(16)
    .optional(),
});
export type Draft = z.infer<typeof draftSchema>;

export type Constraint = {
  asset: Asset;
  before?: bigint;
  floor?: bigint;
  authority?: Extract<Rule, { kind: 'preserveAuthority' }>;
  ruleIds: number[];
};

// A stale client snapshot must never turn into a weaker on-chain threshold.
export function normalize(input: unknown) {
  const policy = policySchema.parse(input);
  const accounts = new Map<string, Constraint>();
  let deadline: { slot: bigint; ruleIds: number[] } | undefined;
  for (const [id, r] of policy.rules.entries()) {
    if (r.kind === 'expiresAt') {
      deadline ??= { slot: BigInt(r.slot), ruleIds: [] };
      if (BigInt(r.slot) < deadline.slot) deadline.slot = BigInt(r.slot);
      deadline.ruleIds.push(id);
      continue;
    }
    const a = r.asset;
    const c: Constraint = accounts.get(a.account) ?? { asset: a, ruleIds: [] };
    if (JSON.stringify(c.asset) !== JSON.stringify(a)) throw Error(`Conflicting asset at rule ${id}`);
    accounts.set(a.account, c);
    c.ruleIds.push(id);
    if (r.kind === 'preserveAuthority') {
      if (c.authority) throw Error('Duplicate authority constraint');
      if (!r.delegate && r.delegatedAmount !== '0') throw Error('Missing delegate');
      c.authority = r;
      continue;
    }
    const n = BigInt(r.amount);
    let floor = n;
    if (r.kind !== 'preserveBalance') {
      const before = BigInt(r.before);
      if (c.before !== undefined && c.before !== before) throw Error('Conflicting balance snapshots');
      c.before = before;
      floor = r.kind === 'minReceive' ? before + n : before > n ? before - n : 0n;
      if (floor > U64_MAX) throw Error('Unrepresentable receipt: u64 overflow');
    }
    if (c.floor === undefined || floor > c.floor) c.floor = floor;
  }
  return { policy, accounts: [...accounts.values()], deadline };
}
