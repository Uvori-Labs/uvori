import { test } from 'node:test';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { api } from '../dist/server.js';
import { example } from '../dist/scenarios.js';

test('Local API: run, validate, compile and verify; no send or remote VM input', async (t) => {
  const server = api().listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, data, headers = {}) =>
    fetch(`${base}/v1/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: typeof data === 'string' ? data : JSON.stringify(data),
    });
  assert.equal((await (await fetch(`${base}/health`)).json()).broadcast, false);
  const run = await (await post('run', { scenario: 'spend' })).json();
  assert.equal(run.verdict, 'guard-failed');
  assert.equal(run.protected.after.source.amount, '2000');
  assert.equal(run.normal.after.source.amount, '1000');
  const input = { policy: run.policy, draft: run.draft };
  const normalized = await (await post('validate', input.policy)).json();
  assert.equal(normalized.constraints[0].floor, '1900');
  const { wire } = await (await post('compile', input)).json();
  assert.equal((await (await post('verify', { ...input, wire })).json()).matches, true);
  assert.equal((await post('send', input)).status, 404);
  assert.equal((await post('run', { scenario: 'allowed', wire })).status, 422);
  assert.equal((await post('run', {}, { origin: 'https://example.org' })).status, 403);
  assert.equal((await post('compile', '{')).status, 400);
  assert.equal((await post('compile', 'x'.repeat(65537))).status, 413);
});

test('CLI reads stdin, emits machine-readable results, exits nonzero on mismatch', () => {
  const cli = (name, data) =>
    spawnSync(process.execPath, ['dist/cli.js', name, '-'], {
      input: JSON.stringify(data),
      encoding: 'utf8',
    });
  const input = example({ scenario: 'spend' });
  const result = cli('compile', input);
  assert.equal(result.status, 0, result.stderr);
  const { wire } = JSON.parse(result.stdout);
  assert.equal(cli('verify', { ...input, wire }).status, 0);
  assert.equal(cli('verify', { ...input, wire: '' }).status, 2);
  assert.equal(cli('validate', { version: 1, rules: [] }).status, 1);
});
