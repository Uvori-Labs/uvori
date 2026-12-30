# Contributing to UVORI

Start with the [compiler quickstart](README.md#try-the-compiler) and the
[local VM setup](README.md#run-the-local-vm). Use synthetic accounts only.
For a security-sensitive report, follow [SECURITY.md](SECURITY.md) instead of
opening a public issue.

## A useful first change

Pick a boundary where a wallet or agent needs a predictable answer. For example,
show what happens when a balance changes by one raw unit after approval. Start with
a failing test in `tests/`, then change the smallest relevant module in `src/`.

- For a policy, define its units, observation point, supported account layouts
  and trust assumptions. Cover the inclusive boundary, rejection, stale input
  and committed state after failure. See [adding a policy](ARCHITECTURE.md#adding-a-policy).
- For an adapter, document which fields are trusted, which are checked against
  instruction bytes and which remain unchecked. Supply a deterministic offline
  fixture. Keep live quotes and mutable network data out of tests.
- For a performance change, compare `npm run bench` before and after. Include
  transaction size and compute units for both successful and rejected operations.

## Before opening a pull request

1. Run `npm test`, `npm run bench` and `npm pack --dry-run --ignore-scripts`.
2. Describe the behavior change, failure mode, reproduction and relevant tests.
3. Keep generated output, wallets, credentials, RPC tokens and `.so` files local.
   Never change a pinned executable hash just to fix a failing download. Provide
   the program address, upgrade slot, provenance and review rationale separately.

Use Node ESM with strict TypeScript, `.js` import suffixes and decimal strings
for raw amounts. Formatting: Prettier with single quotes and a 110-column width.
Submissions are governed by the repository's [Apache 2.0 license](LICENSE).
