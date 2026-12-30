import { z } from 'zod';
import {
  Actions,
  Ed25519SessionAuthority,
  Swig,
  SWIG_PROGRAM_ADDRESS,
  findSwigPda,
  createEd25519SessionAuthorityInfo,
  getAddAuthorityInstructions,
  getCreateSessionInstructions,
  getRemoveAuthorityInstructions,
  getSignInstructions,
  getSwigSystemAddress,
  toAddress,
} from '@swig-wallet/kit';
import { compile } from './compiler.js';
import { SYSTEM } from './guards.js';
import { draftSchema, key, units, type Draft, type Policy } from './policy.js';

const positive = units.refine((s) => s !== '0', 'Expected positive amount');
const id = z.number().int().min(0).max(0xffffffff);
const snapshot = z.strictObject({
  address: key,
  owner: z.literal(String(SWIG_PROGRAM_ADDRESS)),
  data: z.string().max(131072).base64(),
});
const envelope = z.strictObject({
  account: snapshot,
  feePayer: key,
  blockhash: key,
  lastValidBlockHeight: units,
});
const grant = z.strictObject({
  issuer: key,
  recipient: key,
  totalLamports: positive,
  durationSlots: positive,
});
const management = envelope.extend({ adminRole: id });
const session = envelope.extend({ role: id, grant, sessionKey: key });
export const paymentSchema = session.extend({
  amount: positive,
  maxPerTransfer: positive,
  reserve: units,
  currentSlot: units,
  walletBalance: units,
});
export type AgentPayment = z.infer<typeof paymentSchema>;
type Envelope = z.infer<typeof envelope>;
type Grant = z.infer<typeof grant>;

async function load(input: Envelope) {
  const { address, data } = input.account;
  const swig = Swig.fromRawAccountData(address, new Uint8Array(Buffer.from(data, 'base64')));
  if (swig.accountVersion() !== 'v2' || (await findSwigPda(Uint8Array.from(swig.id))) !== address)
    throw Error('Expected a Swig v2 account with its canonical address');
  if ((await getSwigSystemAddress(swig)) === input.feePayer) throw Error('Use an independent fee payer');
  return swig;
}

function limits(recipient: string, amount: bigint) {
  return Actions.set()
    .programLimit({ programId: SYSTEM })
    .solDestinationLimit({
      destination: recipient,
      amount,
    })
    .get();
}

function draft(input: Envelope, instructions: Awaited<ReturnType<typeof getSignInstructions>>): Draft {
  return draftSchema.parse({
    version: 0,
    feePayer: input.feePayer,
    blockhash: input.blockhash,
    lastValidBlockHeight: input.lastValidBlockHeight,
    instructions: instructions.map((ix) => ({
      program: ix.programAddress,
      data: Buffer.from(ix.data).toString('base64'),
      accounts: ix.accounts.map(({ address, role }) => ({ address, role })),
    })),
  });
}

/** Owner-side builders only. No key input, signing, submission or implicit role creation. */
export async function addAgentRole(input: z.infer<typeof management> & { grant: Grant }) {
  const request = management.extend({ grant }).parse(input);
  const swig = await load(request);
  const { issuer, recipient, totalLamports, durationSlots } = request.grant;
  const wallet = await getSwigSystemAddress(swig);
  if (
    [recipient, request.feePayer, wallet].includes(issuer) ||
    wallet === recipient ||
    swig.roles.some(
      (role) => role.authority.addressString === issuer || role.authority.signerAddressString === issuer,
    )
  )
    throw Error('Use a dedicated session issuer');
  const authority = createEd25519SessionAuthorityInfo(issuer, BigInt(durationSlots));
  return draft(
    request,
    await getAddAuthorityInstructions(
      swig,
      request.adminRole,
      authority,
      limits(recipient, BigInt(totalLamports)),
      { preFetch: false, payer: request.feePayer },
    ),
  );
}

async function checkedRole(request: z.infer<typeof session>) {
  const swig = await load(request);
  const role = swig.findRoleById(request.role);
  const { recipient, issuer, totalLamports, durationSlots } = request.grant;
  if (
    !role ||
    !(role.authority instanceof Ed25519SessionAuthority) ||
    role.authority.addressString !== issuer ||
    role.authority.maxDuration !== BigInt(durationSlots)
  )
    throw Error('Session authority mismatch');
  if (
    [issuer, recipient, request.feePayer, await getSwigSystemAddress(swig)].includes(request.sessionKey) ||
    swig.roles.some(
      (other) =>
        other.authority.addressString === request.sessionKey ||
        (other.id !== role.id && other.authority.signerAddressString === request.sessionKey),
    )
  )
    throw Error('Session key must be independent');
  const remaining = role.actions.solSpendLimit();
  // Compare the complete action set, not just the presence of one allowed permission.
  if (
    remaining === null ||
    remaining > BigInt(totalLamports) ||
    !Buffer.from(role.actions.bytes()).equals(Buffer.from(limits(recipient, remaining).bytes()))
  )
    throw Error('Role does not match the restricted SOL grant');
  return { swig, authority: role.authority, remaining };
}

export async function openAgentSession(input: z.infer<typeof session>) {
  const request = session.parse(input);
  const { swig } = await checkedRole(request);
  return draft(
    request,
    await getCreateSessionInstructions(
      swig,
      request.role,
      toAddress(request.sessionKey),
      BigInt(request.grant.durationSlots),
      { preFetch: false, payer: request.feePayer },
    ),
  );
}

export async function revokeAgentRole(input: z.infer<typeof management> & { role: number }) {
  const request = management.extend({ role: id }).parse(input);
  const swig = await load(request);
  if (
    request.role === request.adminRole ||
    !(swig.findRoleById(request.role)?.authority instanceof Ed25519SessionAuthority)
  )
    throw Error('Expected a separate session role');
  return draft(
    request,
    await getRemoveAuthorityInstructions(swig, request.adminRole, request.role, {
      preFetch: false,
      payer: request.feePayer,
    }),
  );
}

/** Rebuild a SOL payment from trusted inputs. Never accept arbitrary agent instructions. */
export async function planAgentPayment(input: AgentPayment) {
  const request = paymentSchema.parse(input);
  const { swig, authority, remaining } = await checkedRole(request);
  if (
    authority.signerAddressString !== request.sessionKey ||
    authority.expirySlot <= BigInt(request.currentSlot)
  )
    throw Error('Wrong or expired session');
  const amount = BigInt(request.amount);
  if (amount > remaining || amount > BigInt(request.maxPerTransfer)) throw Error('Payment exceeds allowance');
  if (BigInt(request.walletBalance) - amount < BigInt(request.reserve)) throw Error('Insufficient reserve');
  const wallet = await getSwigSystemAddress(swig);
  if (wallet === request.grant.recipient) throw Error('Invalid recipient');
  const data = Buffer.alloc(12);
  data.writeUInt32LE(2);
  data.writeBigUInt64LE(amount, 4);
  const instructions = await getSignInstructions(
    swig,
    request.role,
    [
      {
        programAddress: toAddress(SYSTEM),
        data: new Uint8Array(data),
        accounts: [
          { address: wallet, role: 3 },
          { address: toAddress(request.grant.recipient), role: 1 },
        ],
      },
    ],
    false,
    { preFetch: false, payer: request.feePayer },
  );
  const body = draft(request, instructions);
  const asset = { kind: 'sol' as const, account: String(wallet) };
  const policy: Policy = {
    version: 1,
    rules: [
      { kind: 'maxSpend', asset, before: request.walletBalance, amount: request.amount },
      { kind: 'preserveBalance', asset, amount: request.reserve },
      { kind: 'expiresAt', slot: String(authority.expirySlot - 1n) },
    ],
  };
  const plan = compile(policy, body);
  if (plan.signers.length !== 2 || !plan.signers.includes(request.sessionKey))
    throw Error('Unexpected signer set');
  return {
    policy,
    draft: body,
    plan,
    remainingBefore: String(remaining),
    roleLimits: ['destination', 'cumulativeLamports', 'sessionExpiry'],
    messageOnly: ['maxSpend', 'reserve'],
  };
}
