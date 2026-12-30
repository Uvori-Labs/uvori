# Architecture

The compiler's unit of enforcement is one signed Solana message. Policy parsing,
compilation, message verification and simulation are off-chain. No custom UVORI
program is deployed. Checking instructions execute in the same transaction as the
body. Optional persistent role state belongs to the existing Swig program.

1. `src/policy.ts` parses version 1 policy objects. The normalized representation
   groups by exact account, checks consistent asset identity and snapshot, keeps
   the strongest floor and earliest deadline, and retains source rule indexes.
2. `src/guards.ts` lowers these constraints to [Lighthouse](https://github.com/Jac0xb/lighthouse)
   and [Shield](https://github.com/solana-asm/shield). Lighthouse's generated Kit
   client encodes account layout, owner, mint, state, balance and authority checks.
   The two Shield instructions use one little-endian u64 each. `balance_floor`
   assumes zero-length account data, so Lighthouse checks owner and length first.
3. `src/compiler.ts` builds a prefix of preconditions, the original ordered body,
   then postconditions. Exact initial equality + final lower bound implements a net
   delta without writable scratch accounts. This trades availability under contention
   for a simpler invariant. A changing snapshot requires user-approved recompilation.
4. The builder uses Kit's legacy/v0/v1 serialization, counts signature slots in
   1,232/1,232/4,096 byte limits, and applies conservative caps of 64 distinct keys
   and 64 top-level instructions. CPI also consumes trace space; compilation cannot
   predict actual CPI count, dynamic CU or landing. No automatic splitting, changing
   fees or falling back to an unguarded transaction. Existing budget instructions
   stay in the body. Position-sensitive protocols require adapter testing.
5. `verify` deterministically rebuilds from trusted inputs and compares message bytes.
   `src/integration.ts` handles unsigned imports and opt-in RPC simulation.
6. `src/commands.ts` shares JSON handling between the CLI and loopback HTTP service.
   `src/scenarios.ts` creates known operations. `src/sandbox.ts` dispatches a paired
   run to `tools/svm.py`, using solders' native LiteSVM implementation. Each arm
   starts from fresh synthetic accounts at slot 100, signs with public fixture keys,
   actually executes, and reads committed account state. Simulation is not used to
   infer rollback. The local VM does not rely on the user's RPC or keys.
7. `src/agent.ts` decodes a supplied Swig v2 snapshot and checks the full action
   encoding before building a session or SOL payment. `tests/swig_vm.py` replays
   the same ordered lifecycle from genesis for each test branch. Separate controls
   run raw Swig instructions without UVORI checks to isolate role enforcement.
8. `src/jupiter.ts` maps a [Jupiter build](https://api.jup.ag/swap/v2/build)
   to a single inspected swap plus pre/post checks. Validated idempotent creation
   instructions are dropped because both ATAs must exist before the first check.
   The adapter never copies a suggested priority price. The quote is not a trusted
   price oracle and the remaining DEX route is not fully decoded.
9. `src/mcp.ts` exposes local JSON tools over stdio. It cannot activate a role,
   submit messages or fetch a route. The live quote is opt-in via SDK or CLI.

## Regression measurements

On Windows x64, Node 24.18, solders 0.29 and pinned binaries, v0:

- Allowed 100-unit transfer with spend and authority checks: 343 → 755 bytes,
  76 → 14,606 CU. The operational cost matters even when the transaction passes.
- Under-delivering settlement: 488 → 988 bytes, 226 → 13,963 CU before rejection.
  Only 244 bytes remain in a v0 envelope. This is not a Jupiter compatibility claim.
- Expired transfer: 343 → 386 bytes; guarded execution stops before the transfer.

Run `npm run bench` to reproduce. Failure-path CU is not a recommended budget.
`tests/settlement.test.mjs` caps the successful local settlement at 30,000 CU
and its protected v0 message at 1,050 bytes.

## Adding a policy

Specify its units, trust assumptions, account binding, observation point and failure
behavior first. Add a strict schema variant, normalization rule, lowering and coverage
mapping. Include success at the inclusive boundary, one-unit failure, stale state,
misbound account and rollback tests. Test against the pinned executable, not just
the client encoder. Keep fixtures under `policies/v1/` in sync with those tests.
Stateful limits need an independently enforced signer role or smart account and a
separate design review; a counter in this HTTP process is not sufficient.
