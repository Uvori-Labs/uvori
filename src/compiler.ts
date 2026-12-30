import {
  address,
  blockhash,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  getBase64EncodedWireTransaction,
  getTransactionSize,
  getTransactionDecoder,
  type Instruction,
  type AddressesByLookupTableAddress,
} from '@solana/kit';
import { draftSchema, normalize, type Draft } from './policy.js';
import { guards, SYSTEM, type Step } from './guards.js';

function operationSteps(draft: Draft): Step[] {
  return draft.instructions.map((ix) => ({
    phase: 'operation',
    label: 'operation',
    ruleIds: [],
    instruction: {
      programAddress: address(ix.program),
      accounts: ix.accounts.map((meta) => ({ address: address(meta.address), role: meta.role })),
      data: new Uint8Array(Buffer.from(ix.data, 'base64')),
    },
  }));
}

function assemble(draft: Draft, steps: Step[]) {
  if (steps.length > 64) throw Error('Instruction limit exceeded');
  const instructions: Instruction[] = steps.map((s) => s.instruction);
  const keys = new Set([draft.feePayer]);
  for (const ix of instructions) {
    keys.add(ix.programAddress);
    for (const meta of ix.accounts ?? []) keys.add(meta.address);
  }
  if (keys.size > 64) throw Error('Account limit exceeded');
  const fields = {
    feePayer: { address: address(draft.feePayer) },
    lifetimeConstraint: {
      blockhash: blockhash(draft.blockhash),
      lastValidBlockHeight: BigInt(draft.lastValidBlockHeight),
    },
    instructions,
  };
  if (draft.version !== 0 && draft.lookupTables?.length) throw Error('Lookup tables require v0');
  const tables: AddressesByLookupTableAddress = Object.fromEntries(
    (draft.lookupTables ?? []).map((t) => [address(t.address), t.entries.map((a) => address(a))]),
  );
  if (Object.keys(tables).length !== (draft.lookupTables?.length ?? 0)) throw Error('Duplicate lookup table');
  const message =
    draft.version === 0
      ? compressTransactionMessageUsingAddressLookupTables({ ...fields, version: 0 }, tables)
      : draft.version === 1
        ? { ...fields, version: 1 as const }
        : { ...fields, version: 'legacy' as const };
  const tx = compileTransaction(message);
  const bytes = getTransactionSize(tx);
  const limit = draft.version === 1 ? 4096 : 1232;
  if (bytes > limit) throw Error(`Transaction too large: ${bytes}/${limit}`);
  return {
    wire: getBase64EncodedWireTransaction(tx),
    bytes,
    limit,
    signers: Object.keys(tx.signatures),
    steps: steps.map(({ instruction, ...step }, index) => ({
      ...step,
      index,
      program: instruction.programAddress,
      accounts: instruction.accounts?.map((m) => m.address) ?? [],
    })),
  };
}

/** Internal baseline for comparing costs; never used as a fallback. */
export function baseline(input: unknown) {
  const draft = draftSchema.parse(input);
  return assemble(draft, operationSteps(draft));
}

export function compile(policy: unknown, transaction: unknown) {
  const ir = normalize(policy);
  const draft = draftSchema.parse(transaction);
  if (
    draft.instructions.some(
      (ix) =>
        ix.program === SYSTEM &&
        Buffer.from(ix.data, 'base64')
          .subarray(0, 4)
          .equals(Buffer.from([4, 0, 0, 0])),
    )
  ) {
    throw Error('Durable nonce not supported');
  }
  for (const c of ir.accounts) {
    if (
      c.asset.account !== draft.feePayer &&
      !draft.instructions.some((ix) => ix.accounts.some((m) => m.address === c.asset.account && m.role & 1))
    ) {
      throw Error(`Target not writable in operation: ${c.asset.account}`);
    }
    if (draft.lookupTables?.some((t) => t.entries.includes(c.asset.account))) {
      throw Error('Guard targets must use static keys; omit this lookup table');
    }
  }
  const { before, after } = guards(ir);
  const result = assemble(draft, [...before, ...operationSteps(draft), ...after]);
  const coverage = ir.policy.rules.map(({ kind }, id) => ({
    id,
    kind,
    mode: 'onchain' as const,
    instructions: result.steps.filter((s) => s.ruleIds.includes(id)).map((s) => s.index),
  }));
  if (coverage.some((c) => !c.instructions.length)) throw Error('Missing guard');
  const constraints = ir.accounts.map(({ asset, before, floor }) => ({
    asset,
    before: before?.toString(),
    floor: floor?.toString(),
    feePayer: asset.account === draft.feePayer,
  }));
  return {
    ...result,
    coverage,
    constraints,
    version: draft.version,
    expiresAt: ir.deadline?.slot.toString(),
    balanceBasis: 'after-network-fee' as const,
  };
}

/** Compare the full message, including order, keys, fee payer and blockhash.
 * Signatures are deliberately not checked here; verification is for pre-sign use. */
export function verify(policy: unknown, trustedDraft: unknown, candidate: string) {
  const expected = compile(policy, trustedDraft);
  if (typeof candidate !== 'string' || candidate.length !== expected.wire.length) return false;
  try {
    const wire = Buffer.from(candidate, 'base64');
    if (wire.toString('base64') !== candidate || wire.length !== expected.bytes) return false;
    const decode = getTransactionDecoder();
    const actual = decode.decode(new Uint8Array(wire));
    const original = decode.decode(new Uint8Array(Buffer.from(expected.wire, 'base64')));
    return (
      Object.keys(actual.signatures).length === expected.signers.length &&
      Buffer.from(actual.messageBytes).equals(Buffer.from(original.messageBytes))
    );
  } catch {
    return false;
  }
}
