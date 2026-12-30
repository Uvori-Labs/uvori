import { address, AccountRole, getU64Encoder, type Instruction } from '@solana/kit';
import {
  EquatableOperator as Eq,
  IntegerOperator as Int,
  getAssertAccountInfoMultiInstruction,
  getAssertTokenAccountInstruction,
  type TokenAccountAssertionArgs,
} from 'lighthouse-sdk';
import type { normalize } from './policy.js';

export const TOKEN = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const SYSTEM = address('11111111111111111111111111111111');
const FLOOR = address('SLDwNtfXVRXuW29kMWLkvs8QX6xkdg8qjPuV6WQ25Hb');
const DEADLINE = address('SLDyTxMbunLA51WADZKpXNZ49mFnhsPxtZSp4Rbr4ja');
const u64 = getU64Encoder();

export interface Step {
  instruction: Instruction;
  label: string;
  ruleIds: number[];
  phase: 'before' | 'after' | 'operation';
}

export function guards(ir: ReturnType<typeof normalize>) {
  const before: Step[] = [],
    after: Step[] = [];
  if (ir.deadline)
    before.push({
      label: 'shield.slotDeadline',
      phase: 'before',
      ruleIds: ir.deadline.ruleIds,
      instruction: { programAddress: DEADLINE, accounts: [], data: u64.encode(ir.deadline.slot) },
    });
  for (const { asset, ruleIds, authority, before: initial, floor } of ir.accounts) {
    const targetAccount = address(asset.account);
    const authorityIds = ruleIds.filter((i) => ir.policy.rules[i]?.kind === 'preserveAuthority');
    const balanceIds = ruleIds.filter((i) => !authorityIds.includes(i));
    for (const phase of ['before', 'after'] as const) {
      const steps = phase === 'before' ? before : after;
      const push = (label: string, instruction: Instruction, ids = ruleIds) =>
        steps.push({ phase, label, instruction, ruleIds: ids });
      const token = (assertion: TokenAccountAssertionArgs, ids = ruleIds) =>
        push(
          `lighthouse.token.${assertion.__kind}`,
          getAssertTokenAccountInstruction({ targetAccount, assertion }),
          ids,
        );
      const value = phase === 'before' ? initial : floor;
      const operator = phase === 'before' ? Int.Equal : Int.GreaterThanOrEqual;
      // Shield's floor ABI assumes zero-length data. Check layout and program ownership first.
      push(
        'lighthouse.account.layout',
        getAssertAccountInfoMultiInstruction({
          targetAccount,
          assertions: [
            { __kind: 'Owner', operator: Eq.Equal, value: asset.kind === 'sol' ? SYSTEM : TOKEN },
            { __kind: 'DataLength', operator: Int.Equal, value: asset.kind === 'sol' ? 0n : 165n },
            ...(asset.kind === 'sol' && phase === 'before' && value !== undefined
              ? [{ __kind: 'Lamports' as const, operator, value }]
              : []),
          ],
        }),
      );
      if (asset.kind === 'sol') {
        if (phase === 'after' && value !== undefined)
          push('shield.balanceFloor', {
            programAddress: FLOOR,
            accounts: [{ address: targetAccount, role: AccountRole.READONLY }],
            data: u64.encode(value),
          });
      } else {
        token({ __kind: 'Mint', operator: Eq.Equal, value: address(asset.mint) });
        token({ __kind: 'Owner', operator: Eq.Equal, value: address(asset.owner) });
        token({ __kind: 'State', operator: Int.Equal, value: 1 });
        if (value !== undefined) token({ __kind: 'Amount', operator, value }, balanceIds);
        if (authority) {
          token(
            {
              __kind: 'Delegate',
              operator: Eq.Equal,
              value: authority.delegate ? address(authority.delegate) : null,
            },
            authorityIds,
          );
          token(
            { __kind: 'DelegatedAmount', operator: Int.Equal, value: BigInt(authority.delegatedAmount) },
            authorityIds,
          );
          token(
            {
              __kind: 'CloseAuthority',
              operator: Eq.Equal,
              value: authority.closeAuthority ? address(authority.closeAuthority) : null,
            },
            authorityIds,
          );
        }
      }
    }
  }
  return { before, after };
}
