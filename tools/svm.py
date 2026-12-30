"""Offline test worker. Fixed public test seeds, no wallet/RPC access."""
import base64
import hashlib
import json
from pathlib import Path
import struct
import sys

from solders.account import Account
from solders.keypair import Keypair
from solders.litesvm import LiteSVM
from solders.pubkey import Pubkey
from solders.transaction import VersionedTransaction
from solders.transaction_metadata import FailedTransactionMetadata

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
TOKEN = Pubkey.from_string("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")
PAYER, OWNER, POOL = (Keypair.from_seed(bytes([i]) * 32) for i in range(1, 4))
SOURCE, DEST, MINT, OTHER = (Keypair.from_seed(bytes([i]) * 32).pubkey() for i in range(4, 8))


def programs(include_swig=False):
    for spec in json.loads((FIXTURES / "programs.json").read_text()):
        if spec["name"] == "swig" and not include_swig:
            continue
        path = FIXTURES / "bin" / (spec["name"] + ".so")
        data = path.read_bytes()
        if hashlib.sha256(data).hexdigest() != spec["sha256"]:
            raise RuntimeError("Unrecognized program build: " + spec["name"])
        yield Pubkey.from_string(spec["address"]), data


def setup(binaries):
    vm = LiteSVM()
    for address, elf in binaries:
        vm.add_program(address, elf)
    vm.warp_to_slot(100)
    for key in (PAYER, OWNER, POOL):
        vm.set_account(key.pubkey(), Account(2_000_000_000, b"", Pubkey.default()))
    # Initialized classic SPL accounts. No delegate, native reserve or close authority.
    for key, owner, amount in [(SOURCE, OWNER, 2000), (DEST, POOL, 500)]:
        data = bytearray(165)
        struct.pack_into("<32s32sQ", data, 0, bytes(MINT), bytes(owner.pubkey()), amount)
        data[108] = 1
        vm.set_account(key, Account(vm.minimum_balance_for_rent_exemption(165), bytes(data), TOKEN))
    return vm


def balances(vm):
    def token(key):
        data = vm.get_account(key).data
        return {
            "amount": str(struct.unpack_from("<Q", data, 64)[0]),
            "owner": str(Pubkey.from_bytes(data[32:64])),
            "delegate": str(Pubkey.from_bytes(data[76:108])) if data[72] else None,
        }
    return {
        "source": token(SOURCE), "destination": token(DEST),
        "walletLamports": str(vm.get_balance(OWNER.pubkey())),
        "poolLamports": str(vm.get_balance(POOL.pubkey())),
        "payerLamports": str(vm.get_balance(PAYER.pubkey())),
    }


def execute(encoded, binaries):
    vm = setup(binaries)
    unsigned = VersionedTransaction.from_bytes(base64.b64decode(encoded, validate=True))
    message = unsigned.message
    if message.recent_blockhash != vm.latest_blockhash():
        raise ValueError("Expected local blockhash")
    required = message.account_keys[:message.header.num_required_signatures]
    signed = VersionedTransaction(message, [k for k in (PAYER, OWNER, POOL) if k.pubkey() in required])
    before = balances(vm)
    outcome = vm.send_transaction(signed)
    failed = isinstance(outcome, FailedTransactionMetadata)
    meta = outcome.meta() if failed else outcome
    error = outcome.err() if failed else None
    return {
        "ok": not failed, "error": str(error) if failed else None,
        "failedInstruction": getattr(error, "index", None),
        "bytes": len(bytes(signed)), "cu": meta.compute_units_consumed(),
        "fee": str(meta.fee()), "logs": meta.logs(), "before": before, "after": balances(vm),
    }


if __name__ == "__main__":
    builds = list(programs())
    print(json.dumps([execute(tx, builds) for tx in json.load(sys.stdin)]))
