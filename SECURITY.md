# Experimental — no independent audit

Use only isolated test assets. The project is an unsigned transaction builder and
a test harness. It does not custody funds, sign grants or verify an investment.
All test seeds are public. Never fund fixture addresses, reuse seeds or send secrets
to CLI/API inputs. The local service is not authenticated or suitable for public hosting.

## Reporting a security issue

Use [GitHub private vulnerability reporting](https://github.com/Uvori-Labs/uvori/security/advisories/new)
instead of a public issue. Include the affected commit, expected policy behavior,
observed result and a minimal offline example using synthetic accounts. Do not send
private keys, seed phrases, live signed transactions or privileged RPC URLs.

## What must be trusted

- The policy author and signer must approve the original operations, exact accounts,
  amounts, mint, authority, fee payer, fees and expiry independently of the agent.
  The trusted verifier must compare the final message with those inputs. Calling
  `/verify` with everything supplied by the same untrusted party proves nothing
  about user consent. Recompile and request approval again after changes.
- Verification uses the same compiler; it can detect message changes, not a shared
  compiler bug. It does not verify signature validity, blockhash freshness or ALT
  provenance. Obtain lookup snapshots from trusted infrastructure. Protected targets
  must remain static. `lastValidBlockHeight` is client metadata, not an enforced slot.
- The cluster, program IDs, deployed code and any upgrade authorities are part of
  the trust boundary. The local manifest pins test bytes only. It is not a source
  audit, a reproducible-build attestation or an on-chain program hash lock.
- A wallet or agent with unrestricted signing authority can simply sign a different
  transaction. Do not give an agent an unrestricted key. The compiler alone does
  not impose a wallet-wide budget, recipient restriction or mandatory approval.

## Adapter boundaries

- Swig v2, not the SDK, enforces the configured SOL destination, cumulative role
  allowance, session validity and role removal. This applies **only** to funds
  controlled through that restricted role. Other roles, the issuer, session
  renewal and admin authority require independent management. A revocation is
  effective only after execution; transactions can land before it. Never expose
  owner or issuer keys to the session holder. A grant is not a recurring budget.
- The `maxPerTransfer` parameter is an SDK check. For the exact approved payment,
  UVORI also enforces a net debit at most the requested amount and a final reserve.
  A session holder able to construct another message and pay its fees can omit
  these outer checks. The separate fee payer is **not** a mandatory co-signer at
  the role level. Use a wallet with a mandatory authorization path for such rules.
- Account snapshots, balances, slot, role ID, fee payer and grant configuration
  must come from independently trusted sources. Verifying the owner field, PDA
  and action bytes cannot establish snapshot authenticity, freshness or past
  spending. A remaining allowance is not evidence of the original grant size.
  Decode and review all proposed changes before authorizing them outside UVORI.
- Jupiter's fixed route header and account prefix are checked, not every DEX,
  CPI, route payload or other writable account. The taker is the writable fee
  payer. Native SOL and unrelated token balances are not covered by the adapter.
  Slippage relative to an untrusted quote is not fair value. Set an independent
  absolute minimum, inspect all accounts, and verify the entire final message.
  Compilation does not prove executable liquidity, compute headroom or landing.
- MCP inputs and outputs are untrusted proposals. Do not auto-sign output or
  accept agent-supplied approval parameters as user consent. The Swig payment and
  Jupiter swap adapters are separate; the SOL role is **not** a delegated DEX role.

## Scope

Balance checks constrain **net** movement of named accounts, not gross transfers,
temporary authority changes, all CPI targets, all funds of a wallet, recipient
identity across intermediate hops or the economic value of an asset. The token
authority rule covers token accounts, not mint/freeze authorities. It is opt-in.
An SPL balance alone is not proof of future transferability. No price feed is used.

Only pre-existing initialized classic SPL accounts and plain zero-data System balances
are supported as protected balances. Token-2022 and its extensions are not modeled.
Account creation, closure, native wrapping, durable nonce transactions and position-
sensitive protocols are outside the tested scope. A guard may make otherwise valid
operations fail. No guarantee covers unlisted accounts.

The fee is charged before the first check. A failing transaction can still cost
network fees, including priority fees. Budget repeated failures separately. VM CU,
features, synthetic balances and test costs may differ from the network.

## Before real funds

Require independent review of the parser/IR, arithmetic, byte encoding, account
identity and ownership, signing path, program provenance, fee treatment, ALTs and
integrations. Reproduce deployed builds and test live protocol fixtures and alternate
wallet flows. Publish scope, findings, remediation, regression tests and reviewed
commit. The Swig smart-account adapter requires its own review of all authority
paths, state accounting, expiry and revocation. No audit of an upstream program
substitutes for review of this integration.
