import { address, getAddressDecoder, getAddressEncoder, getProgramDerivedAddress } from '@solana/kit';
import { z } from 'zod';
import { SYSTEM, TOKEN, transaction } from './index.js';
import { draftSchema, key, units } from './policy.js';

const JUPITER = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
const ATA = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const EVENT = 'D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf';
const positive = units.refine((n) => n !== '0', 'Expected positive raw amount');
export const swapSchema = z.strictObject({
  taker: key,
  inputMint: key,
  outputMint: key,
  inputBefore: units,
  outputBefore: units,
  amount: positive,
  minReceive: positive,
  slippageBps: z.number().int().min(0).max(9999),
});
export type SwapIntent = z.infer<typeof swapSchema>;

const instruction = z.strictObject({
  programId: key,
  accounts: z.array(z.strictObject({ pubkey: key, isSigner: z.boolean(), isWritable: z.boolean() })).max(64),
  data: z.string().max(5500).base64(),
});
// Only the inspected swap instruction is copied. Ignore quote annotations and price suggestions.
const buildSchema = z.object({
  inputMint: key,
  outputMint: key,
  inAmount: positive,
  outAmount: positive,
  otherAmountThreshold: positive,
  slippageBps: z.number().int(),
  swapMode: z.literal('ExactIn'),
  transactionVersion: z.literal(1),
  setupInstructions: z.array(instruction).max(2),
  swapInstruction: instruction,
  otherInstructions: z.array(z.never()).max(0),
  computeBudgetInstructions: z.array(z.never()).max(0),
  addressesByLookupTableAddress: z.strictObject({}),
  cleanupInstruction: z.null(),
  tipInstruction: z.null(),
  blockhashWithMetadata: z.object({
    blockhash: z.array(z.number().int().min(0).max(255)).length(32),
    lastValidBlockHeight: z.number().int().positive(),
  }),
});
type Ix = z.infer<typeof instruction>;
function checkPrefix(ix: Ix, program: string, keys: string[], roles: number[]) {
  if (
    ix.programId !== program ||
    keys.some((key, i) => {
      const meta = ix.accounts[i];
      return meta?.pubkey !== key || Number(meta.isWritable) + 2 * Number(meta.isSigner) !== roles[i];
    })
  )
    throw Error('Unexpected program, account or privilege');
}
async function tokenAccount(owner: string, mint: string) {
  const encode = getAddressEncoder();
  const [account] = await getProgramDerivedAddress({
    programAddress: ATA,
    seeds: [address(owner), TOKEN, address(mint)].map((k) => encode.encode(k)),
  });
  return { kind: 'spl' as const, owner, mint, account };
}
function intent(input: SwapIntent) {
  const parsed = swapSchema.parse(input);
  if (parsed.inputMint === parsed.outputMint || BigInt(parsed.amount) > BigInt(parsed.inputBefore))
    throw Error('Expected distinct mints and sufficient existing input balance');
  return parsed;
}

/** Compile one ExactIn route_v2 for existing, initialized classic SPL ATAs. No execution. */
export async function fromJupiterBuild(input: SwapIntent, response: unknown) {
  const { taker, inputMint, outputMint, inputBefore, outputBefore, amount, minReceive, slippageBps } =
    intent(input);
  const quote = buildSchema.parse(response);
  if (
    inputMint !== quote.inputMint ||
    outputMint !== quote.outputMint ||
    amount !== quote.inAmount ||
    slippageBps !== quote.slippageBps
  )
    throw Error('Quote does not match intent');
  const out = BigInt(quote.outAmount);
  const threshold = out - (out * BigInt(slippageBps)) / 10000n;
  if (BigInt(quote.otherAmountThreshold) !== threshold || out < BigInt(minReceive))
    throw Error('Unacceptable output or slippage threshold');
  const floor = threshold > BigInt(minReceive) ? threshold : BigInt(minReceive);
  const [source, destination] = await Promise.all([
    tokenAccount(taker, inputMint),
    tokenAccount(taker, outputMint),
  ]);
  for (const setup of quote.setupInstructions) {
    const asset = setup.accounts[1]?.pubkey === source.account ? source : destination;
    checkPrefix(setup, ATA, [taker, asset.account, taker, asset.mint, SYSTEM, TOKEN], [3, 1, 0, 0, 0, 0]);
    if (setup.accounts.length !== 6 || setup.data !== 'AQ==') throw Error('Unsupported setup');
  }
  const ix = quote.swapInstruction;
  checkPrefix(
    ix,
    JUPITER,
    [
      taker,
      source.account,
      destination.account,
      inputMint,
      outputMint,
      TOKEN,
      TOKEN,
      JUPITER,
      EVENT,
      JUPITER,
    ],
    [2, 1, 1, 0, 0, 0, 0, 0, 0, 0],
  );
  if (ix.accounts.length <= 10 || ix.accounts.slice(10).some((a) => a.isSigner && a.pubkey !== taker))
    throw Error('Missing route accounts or unexpected signer privileges');
  const data = Buffer.from(ix.data, 'base64');
  // route_v2 fixed header only; the remaining DEX path is not a verified allowlist.
  if (
    data.length <= 34 ||
    data.subarray(0, 8).toString('hex') !== 'bb64facc31c4af14' ||
    data.readBigUInt64LE(8) !== BigInt(amount) ||
    data.readBigUInt64LE(16) !== out ||
    data.readUInt16LE(24) !== slippageBps ||
    data.readUInt32LE(26) !== 0 ||
    data.readUInt32LE(30) === 0
  )
    throw Error('Unsupported route_v2 header, fee or amount');
  const { blockhash, lastValidBlockHeight } = quote.blockhashWithMetadata;
  const draft = draftSchema.parse({
    version: 1,
    feePayer: taker,
    blockhash: getAddressDecoder().decode(Uint8Array.from(blockhash)),
    lastValidBlockHeight: String(lastValidBlockHeight),
    instructions: [
      {
        program: JUPITER,
        data: ix.data,
        accounts: ix.accounts.map((m) => ({
          address: m.pubkey,
          role: Number(m.isWritable) + 2 * Number(m.isSigner),
        })),
      },
    ],
  });
  const builder = transaction()
    .maxSpend(source, inputBefore, amount)
    .minReceive(destination, outputBefore, String(floor))
    .preserveAuthority(source)
    .preserveAuthority(destination);
  const plan = builder.compile(draft);
  if (plan.signers.length !== 1 || plan.signers[0] !== taker) throw Error('Unexpected signer set');
  return {
    draft,
    policy: builder.toJSON(),
    plan,
    quotedOut: String(out),
    minimumOut: String(floor),
    executed: false as const,
  };
}

/** Opt-in HTTPS quote. No RPC, wallet or signing callback. */
export async function buildJupiterSwap(input: SwapIntent) {
  const request = intent(input);
  const { inputMint, outputMint, taker, amount, slippageBps } = request;
  const url = new URL('https://api.jup.ag/swap/v2/build');
  url.search = new URLSearchParams({
    inputMint,
    outputMint,
    taker,
    amount,
    slippageBps: String(slippageBps),
    transactionVersion: '1',
    wrapAndUnwrapSol: 'false',
    maxAccounts: '24',
    attestFlow: 'false',
  }).toString();
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw Error(`Jupiter build HTTP ${response.status}`);
  return fromJupiterBuild(request, await response.json());
}
