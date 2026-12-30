import { compile, verify } from './compiler.js';
import { normalize, type Asset, type Draft, type Rule, type TokenAsset } from './policy.js';

export { compile, verify, normalize };
export { importUnsigned, simulate } from './integration.js';
export {
  draftSchema,
  policySchema,
  type Policy,
  type Asset,
  type Draft,
  type Rule,
  type TokenAsset,
} from './policy.js';
export { SYSTEM, TOKEN } from './guards.js';

export function transaction() {
  const rules: Rule[] = [];
  const api = {
    maxSpend(asset: Asset, before: string, amount: string) {
      rules.push({ kind: 'maxSpend', asset, before, amount });
      return api;
    },
    minReceive(asset: Asset, before: string, amount: string) {
      rules.push({ kind: 'minReceive', asset, before, amount });
      return api;
    },
    preserveBalance(asset: Asset, amount: string) {
      rules.push({ kind: 'preserveBalance', asset, amount });
      return api;
    },
    preserveAuthority(
      asset: TokenAsset,
      delegate: string | null = null,
      delegatedAmount = '0',
      closeAuthority: string | null = null,
    ) {
      rules.push({ kind: 'preserveAuthority', asset, delegate, delegatedAmount, closeAuthority });
      return api;
    },
    expiresAt(slot: string) {
      rules.push({ kind: 'expiresAt', slot });
      return api;
    },
    toJSON() {
      return normalize({ version: 1, rules }).policy;
    },
    compile(draft: Draft) {
      return compile(api.toJSON(), draft);
    },
    verify(draft: Draft, wire: string) {
      return verify(api.toJSON(), draft, wire);
    },
  };
  return api;
}
