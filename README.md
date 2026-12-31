![UVORI — Don’t predict outcomes. Enforce them.](https://raw.githubusercontent.com/Uvori-Labs/uvori/v0.2.0/brand/uvori/citron/social/github-readme.png)

# UVORI · Solana transaction policies

[![CI](https://github.com/Uvori-Labs/uvori/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/Uvori-Labs/uvori/actions/workflows/test.yml)
[Apache 2.0](https://github.com/Uvori-Labs/uvori/blob/main/LICENSE) · [Architecture](https://github.com/Uvori-Labs/uvori/blob/main/ARCHITECTURE.md) · [Security](https://github.com/Uvori-Labs/uvori/blob/main/SECURITY.md) · [Contributing](https://github.com/Uvori-Labs/uvori/blob/main/CONTRIBUTING.md)

UVORI turns a policy and a proposed Solana transaction into an **unsigned message with
on-chain checks**. If you require at least 100 tokens and the operation delivers 99,
the final balance check fails and the transaction rolls back. Network fees may still apply.

- **Wallets:** bind a payment to exact account balances, token authorities and a slot deadline.
- **Developers:** inspect the generated instructions, compare message bytes before signing
  and measure their cost in [LiteSVM](#quick-experiment).
- **Agents:** prepare restricted [Swig payments](#agent-guard--swig-v2) or use seven
  [offline MCP tools](#mcp-over-stdio). The [Jupiter adapter](#jupiter-swap-v2) is separate.

> **Experimental, unaudited.** Use isolated test assets. A signer with unrestricted
> authority can choose a different message. See [the security boundaries](https://github.com/Uvori-Labs/uvori/blob/main/SECURITY.md).
> No wallet, token, API key or hosted service is needed to try the compiler.

## Official mint

The UVORI community token on Solana is `$UVORI`.

```
2sFJQEo8GypoySSHMo7przCMpDrNSGmyBCSeRTqzpump
```

Verify the full address on [uvorilabs.com/token](https://uvorilabs.com/token). A matching
name or symbol is not enough. Holding the token is not required to compile, test or
run the SDK.

## Install the SDK

Use Node.js 22.18+ (tested on Node 24) and ES modules. In a consumer project:

```sh
npm install @uvori/sdk
npx uvori example receive | npx uvori compile -
```

The example compiles an unsigned settlement. Look for a receipt floor of `2100`:
the account starts with `2000` raw units and must gain at least `100`. Inspect
`steps`, `coverage` and `signers` before passing any message to a wallet.

The package includes `@uvori/sdk`, `@uvori/sdk/agent`, `@uvori/sdk/jupiter` and
the `uvori` and `uvori-mcp` executables. Compilation needs neither Python nor a
blockchain connection. To reproduce execution in LiteSVM, use the source checkout.

## Try the compiler

Build from source for development, VM scenarios and the tests. All `node dist/...`
commands below assume this checkout.

```sh
git clone https://github.com/Uvori-Labs/uvori.git
cd uvori
npm ci --ignore-scripts
npm run build
node dist/cli.js example receive | node dist/cli.js compile -
```

## Run the local VM

Use Python 3.13 or 3.14 x64 from the repository root after building the compiler.

**Linux**

```sh
python3 -m venv .venv
.venv/bin/python -m pip install --only-binary=:all: -r requirements.txt
SOLANA_RPC_URL=https://solana-rpc.publicnode.com npm run fixtures
npm test
node dist/cli.js run receive
node dist/cli.js run receive 100 100
npm run bench
```

**Windows (PowerShell)**

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --only-binary=:all: -r requirements.txt
$env:SOLANA_RPC_URL = 'https://solana-rpc.publicnode.com'
npm.cmd run fixtures
npm.cmd test
node dist/cli.js run receive
node dist/cli.js run receive 100 100
npm.cmd run bench
```

Only fixture installation needs a mainnet RPC, via `getMultipleAccounts`. `tools/fixtures.mjs`
resolves ProgramData, checks the loader and pins the executable bytes against
[the manifest](https://github.com/Uvori-Labs/uvori/blob/main/fixtures/programs.json). The VM rechecks SHA-256 before loading.
If a program is upgraded, restore the reviewed binary or review the new build;
do not auto-update the manifest. `node tools/fixtures.mjs --inspect` prints current
digests without accepting them. Existing pinned fixtures and all VM tests run offline.

## Quick experiment

`receive` exchanges a simulated 0.1 SOL payment for a classic SPL transfer of 80 raw units.
The protected wallet already holds 2,000. The required **increase** is 100, so the
final floor is 2,100, not 100. Without checks the balances change. With checks the
last amount assertion fails and both legs roll back. A separate local payer still pays
for three signatures. `receive 100 100` succeeds. These are real System and Token
instructions, not a live DEX swap. No prices, oracles or model inference are involved.

`run <scenario> [amount] [limit]` supports `spend`, `allowed`, `receive`, `reserve`,
`expiry`, `delegate`, `authority`. Amounts are raw units; `reserve` takes lamports,
`expiry` takes transfer units and an inclusive slot (VM slot 100). Authority scenarios
take no amounts. `bench` reports measured CU and serialized sizes, not mainnet estimates.
See [reference measurements](https://github.com/Uvori-Labs/uvori/blob/main/ARCHITECTURE.md#regression-measurements) or download
the benchmark JSON from a successful [CI run](https://github.com/Uvori-Labs/uvori/actions/workflows/test.yml).

## SDK (Node, ESM)

```ts
import { compile, transaction, importUnsigned, verify } from '@uvori/sdk';

// Obtain trusted addresses, amount snapshot and original unsigned wire from the app.
const draft = importUnsigned(wireBase64, lastValidBlockHeightString, trustedLookupTables);
const asset = { kind: 'spl' as const, account, mint, owner };
const policy = transaction()
  .maxSpend(asset, '2000', '100')
  .preserveAuthority(asset)
  .expiresAt(maxSlotString)
  .toJSON();
const plan = compile(policy, draft);
if (!verify(policy, draft, plan.wire)) throw Error('Unexpected message');
```

Alternatively call `.compile(draft)` on the builder. `plan.wire` is unsigned base64.
Keep an independent trusted policy and draft; check the actual message returned by each
integration before signing. `simulate(policy, draft, trustedRpcUrl)` is an optional
read-only check of the compiled wire using `simulateTransaction`; simulation does not
authorize execution. The CLI and HTTP service never submit a transaction to a cluster.

## Agent Guard — Swig v2

`@uvori/sdk/agent` builds **unsigned** v0 drafts for an existing Swig v2 wallet.
Use independent owner, session issuer, agent session and fee payer keys. Never put
secrets into any UVORI call. Refresh the trusted snapshot after each state change.

1. `addAgentRole({ ...frame, adminRole, grant })` proposes a role with a System
   Program permission and a destination-specific cumulative lamport allowance.
2. `openAgentSession({ ...frame, role, grant, sessionKey })` uses the **issuer**
   to activate the agent's public session key. Discover the role ID from fresh state.
3. `planAgentPayment({ ...frame, role, grant, sessionKey, currentSlot, walletBalance,
   amount, maxPerTransfer, reserve })` builds one SOL transfer. `plan.wire` includes
   the checks; `draft` is the unprotected input for trusted re-verification only.
4. `revokeAgentRole({ ...frame, role, adminRole })` proposes removal by a manager.
   Proposals have no effect until separately reviewed, signed, and executed.

`frame` contains `account: { address, owner, data }` (Swig configuration address,
program owner and base64 data), `feePayer`, `blockhash`, `lastValidBlockHeight`.
`grant` contains `issuer`, `recipient`, `totalLamports`, `durationSlots`. Role IDs are
numbers; quantities and slots are decimal strings. `walletBalance` is the separate
Swig **system account** balance. Session duration does not reset the role budget.
See [the complete offline lifecycle](https://github.com/Uvori-Labs/uvori/blob/main/tests/agent.test.mjs) and `node --test tests/agent.test.mjs`
after build. `node dist/cli.js agent-payment <file.json|->` exposes only step 3.

## Jupiter Swap v2

`node dist/cli.js jupiter examples/jupiter.json` explicitly sends the public taker,
mints, input amount and slippage to `api.jup.ag/swap/v2/build`. The example uses
synthetic balances and a public test address. Never fund it. A live route can be
unavailable, unsupported or below the sample floor; that is an error, not a fallback.

`@uvori/sdk/jupiter` offers `buildJupiterSwap(intent)` for that HTTPS request and
`fromJupiterBuild(intent, response)` for offline compilation. Only ExactIn `route_v2`
with a v1 message and two existing classic SPL associated token accounts is supported.
WSOL means an existing wrapped balance, not native SOL. UVORI checks the fixed header,
binds the ATAs, enforces the higher of the user's absolute floor and the quote's
slippage-adjusted floor, and pins default token authorities on both sides.
No tips, extra instructions, automatic wrapping, priority fee or ATA creation.
The adapter **does not** execute the route or approve its DEX accounts. Check wallet
and cluster v1 support, fees, current state and compute/trace limits separately.

## MCP over stdio

Point the local MCP client at `node` with the **absolute** path to
`node_modules/@uvori/sdk/dist/mcp.js` after installation, or `dist/mcp.js` in a built
source checkout. Use the checkout with its VM setup for `uvori_run`.

```json
{"mcpServers":{"uvori":{"command":"node","args":["/absolute/path/to/node_modules/@uvori/sdk/dist/mcp.js"]}}}
```

`uvori_example`, `uvori_validate`, `uvori_compile`, `uvori_verify`, `uvori_run`,
`uvori_agent_payment`, `uvori_jupiter` run offline. Start with `uvori_example` and
`{"scenario":"receive"}`. `uvori_jupiter` takes `{intent,build}` from the caller.
Only `uvori_run` needs the local Python environment and fixtures; it accepts built-in
scenarios, never arbitrary transactions. No remote requests, signing tools, role
administration, broadcast, file paths or custom RPC URLs are exposed through MCP.

## Input contract

See the [settlement, reserve and authority fixtures](https://github.com/Uvori-Labs/uvori/tree/main/policies/v1).
Run `node dist/cli.js example receive`
for a complete `{ policy, draft }` request. Monetary quantities, slots, heights and
snapshots are unsigned base-10 u64 strings, not JS numbers, UI decimals or tickers.
All rules are required. Unknown fields, unsupported methods, overflows and conflicting
asset descriptions are rejected. Rules on the same account intersect.

- `maxSpend(asset, before, amount)` requires initial balance exactly `before`, then
  final balance ≥ `max(0, before − amount)`.
- `minReceive(asset, before, amount)` requires that same initial equality and final
  balance ≥ `before + amount`. A stale snapshot fails even if the move was favorable.
- `preserveBalance(asset, amount)` sets an absolute final floor.
- `preserveAuthority(asset, delegate, delegatedAmount, closeAuthority)` pins classic SPL
  token owner, delegate, allowance and close authority at both boundaries. Defaults:
  `null`, `"0"`, `null`. Set all fields explicitly in JSON.
- `expiresAt(slot)` requires current slot ≤ `slot`, not a timestamp.

Assets are `{kind:"sol", account}` for zero-data System accounts or
`{kind:"spl", account, mint, owner}` for initialized classic SPL accounts.
`before` is measured after Solana charges the fee. Prefer a separate fee payer.

Drafts contain `version` (`"legacy"`, `0`, `1`), `feePayer`, `blockhash`,
`lastValidBlockHeight`, `instructions` and optional v0 `lookupTables` (`address`, `entries`).
Each instruction has `program`, base64 `data` and ordered `accounts` with `address` and
Kit `role`: 0 read, 1 write, 2 read signer, 3 write signer. Use current trusted lookup
table snapshots. Wire import requires an exact unsigned re-encoding. Noncanonical
layouts, v1 configs that cannot round-trip, signatures and durable nonces are unsupported.

## Local interface

`npm start` after build listens on `127.0.0.1:8787` (override `PORT`).
`GET /health` lists examples. JSON endpoints, 64 KiB maximum:

- `POST /v1/validate` — policy → normalized constraints, not an execution verdict.
- `POST /v1/compile` — `{policy,draft}` → unsigned wire, required signers, sizes, phases,
  effective thresholds and mapping from rules to instruction indexes.
- `POST /v1/verify` — `{policy,draft,wire}` → `{matches}` for the full message, not signatures.
- `POST /v1/run` — `{"scenario":"spend","amount":"101","limit":"100"}` → before/after
  balances, fee, logs, CU and failure location for two fresh VMs. No uploaded programs or wires.

`node dist/cli.js validate|compile|verify <file.json|->` uses the same JSON inputs.
Exit 1 means invalid input or infrastructure failure, 2 means a verification mismatch
or an execution error. A successfully reproduced guard rejection is a valid experiment.

## Contributing and licensing

See [architecture and extension points](https://github.com/Uvori-Labs/uvori/blob/main/ARCHITECTURE.md) and the
[contribution guide](https://github.com/Uvori-Labs/uvori/blob/main/CONTRIBUTING.md). UVORI source is licensed under
[Apache 2.0](https://github.com/Uvori-Labs/uvori/blob/main/LICENSE). External programs fetched for local testing are not
redistributed here and remain subject to their respective licenses.
