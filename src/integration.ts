import {
  address,
  decompileTransactionMessage,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  type Instruction,
} from '@solana/kit';
import { z } from 'zod';
import { baseline, compile } from './compiler.js';
import { draftSchema, units, type Draft } from './policy.js';

/** Fail closed if reassembly would silently discard metadata or signatures. */
export function importUnsigned(
  wire: string,
  lastValidBlockHeight: string,
  lookupTables?: Draft['lookupTables'],
) {
  z.string().max(5500).base64().parse(wire);
  const decoded = getTransactionDecoder().decode(new Uint8Array(Buffer.from(wire, 'base64')));
  if (Object.values(decoded.signatures).some(Boolean)) throw Error('Already signed; rebuild before signing');
  const tables = draftSchema.shape.lookupTables.parse(lookupTables);
  const message = decompileTransactionMessage(
    getCompiledTransactionMessageDecoder().decode(decoded.messageBytes),
    {
      lastValidBlockHeight: BigInt(units.parse(lastValidBlockHeight)),
      addressesByLookupTableAddress: Object.fromEntries(
        (tables ?? []).map((t) => [t.address, t.entries.map((e) => address(e))]),
      ),
    },
  );
  if (!('blockhash' in message.lifetimeConstraint)) throw Error('Durable nonce not supported');
  const instructions: readonly Instruction[] = message.instructions;
  const draft = draftSchema.parse({
    version: message.version,
    feePayer: message.feePayer.address,
    blockhash: message.lifetimeConstraint.blockhash,
    lastValidBlockHeight,
    lookupTables: tables,
    instructions: instructions.map((ix) => ({
      program: ix.programAddress,
      data: Buffer.from(ix.data ?? []).toString('base64'),
      accounts: ix.accounts?.map(({ address, role }) => ({ address, role })) ?? [],
    })),
  });
  if (baseline(draft).wire !== wire) throw Error('Unsupported message layout; supply original instructions');
  return draft;
}

const simulation = z.object({
  result: z.object({
    context: z.object({ slot: z.number().int().nonnegative() }),
    value: z.object({
      err: z.union([z.null(), z.string(), z.record(z.string(), z.unknown())]),
      logs: z.array(z.string()).nullable(),
      unitsConsumed: z.number().nonnegative().optional(),
    }),
  }),
});

/** Opt-in read-only RPC call. The caller chooses the trusted RPC. No signing or broadcast. */
export async function simulate(policy: unknown, draft: unknown, rpcUrl: string) {
  const guarded = compile(policy, draft);
  const response = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'simulateTransaction',
      params: [
        guarded.wire,
        { encoding: 'base64', commitment: 'confirmed', sigVerify: false, replaceRecentBlockhash: false },
      ],
    }),
  });
  if (!response.ok) throw Error(`Simulation HTTP ${response.status}`);
  const parsed = simulation.safeParse(await response.json());
  if (!parsed.success) throw Error('RPC rejected simulation or returned incomplete data');
  const { context, value } = parsed.data.result;
  return { advisory: true, slot: context.slot, ok: value.err === null, ...value, guarded };
}
