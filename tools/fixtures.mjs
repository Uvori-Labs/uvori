import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { getAddressDecoder } from '@solana/kit';

const folder = new URL('../fixtures/', import.meta.url);
const manifest = new URL('programs.json', folder);
const loader = 'BPFLoaderUpgradeab1e11111111111111111111111';
const digest = (data) => createHash('sha256').update(data).digest('hex');
const inspect = process.argv.includes('--inspect');
const programs = JSON.parse(await readFile(manifest, 'utf8'));
await mkdir(new URL('bin/', folder), { recursive: true });

async function accounts(keys) {
  const response = await fetch(process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getMultipleAccounts',
      params: [keys, { encoding: 'base64', commitment: 'finalized' }],
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw Error(`RPC HTTP ${response.status}`);
  const { result, error } = await response.json();
  if (error) throw Error(error.message);
  return result.value.map((a, i) => {
    if (!a || a.owner !== loader) throw Error(`Not a loader account: ${keys[i]}`);
    return Buffer.from(a.data[0], 'base64');
  });
}

const pending = [];
for (const program of programs) {
  const url = new URL(`bin/${program.name}.so`, folder);
  const existing = await readFile(url).catch((e) => {
    if (e.code !== 'ENOENT') throw e;
  });
  if (!inspect && existing && digest(existing) === program.sha256) continue;
  pending.push({ ...program, url });
}
if (pending.length) {
  const references = await accounts(pending.map((p) => p.address));
  const keys = references.map((data) => {
    if (data.readUInt32LE() !== 2) throw Error('Invalid program reference');
    return getAddressDecoder().decode(data.subarray(4));
  });
  const binaries = await accounts(keys);
  for (const [i, data] of binaries.entries()) {
    const p = pending[i];
    const elf = data.subarray(45);
    if (data.readUInt32LE() !== 3 || elf.readUInt32BE() !== 0x7f454c46) throw Error('Invalid ELF');
    const sha256 = digest(elf);
    console.log(p.name, keys[i], 'slot', String(data.readBigUInt64LE(4)), sha256);
    if (inspect) continue;
    if (sha256 !== p.sha256) throw Error(`Unreviewed build: ${p.name}`);
    await writeFile(p.url, elf);
  }
}
