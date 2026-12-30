"""Replay a local-only role lifecycle, returning raw account snapshots to the TS test."""
import base64
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from svm import (setup, programs, PAYER, OWNER, POOL, Keypair, Pubkey, Account,
                 VersionedTransaction, FailedTransactionMetadata)

vm = setup(programs(include_swig=True))
keys = [PAYER, OWNER, POOL, Keypair.from_seed(bytes([8])*32)]
request = json.load(sys.stdin)
config, wallet, recipient = map(Pubkey.from_string, request["addresses"])
vm.set_account(recipient, Account(1_000_000, b"", Pubkey.default()))
for i, step in enumerate(request["steps"]):
    if step["slot"] > vm.get_clock().slot:
        vm.warp_to_slot(step["slot"])
    message = VersionedTransaction.from_bytes(base64.b64decode(step["wire"])).message
    required = message.account_keys[:message.header.num_required_signatures]
    tx = VersionedTransaction(message, [k for k in keys if k.pubkey() in required])
    result = vm.send_transaction(tx)
    failed = isinstance(result, FailedTransactionMetadata)
    if i == 0 and not failed:
        vm.set_account(wallet, Account(100_000_000, b"", Pubkey.default()))

state = vm.get_account(config)
meta = result.meta() if failed else result
print(json.dumps({
    "account": {"address": str(config), "owner": str(state.owner),
                "data": base64.b64encode(state.data).decode()} if state else None,
    "walletBalance": str(vm.get_balance(wallet)), "recipient": vm.get_balance(recipient),
    "ok": not failed, "logs": meta.logs(), "cu": meta.compute_units_consumed(),
    "error": str(result.err()) if failed else None,
}))
