import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('MCP stdio: offline tools, example -> compile -> verify -> real rollback, no arbitrary input to VM', async (t) => {
  const transport = new StdioClientTransport({ command: process.execPath, args: ['dist/mcp.js'] });
  const client = new Client({ name: 'uvori-test', version: '1' });
  t.after(() => client.close());
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    'uvori_agent_payment',
    'uvori_compile',
    'uvori_example',
    'uvori_jupiter',
    'uvori_run',
    'uvori_validate',
    'uvori_verify',
  ]);
  assert.ok(tools.every((t) => t.annotations.readOnlyHint && !t.annotations.openWorldHint));
  const call = async (name, args) => {
    const result = await client.callTool({ name: `uvori_${name}`, arguments: args });
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const input = await call('example', { scenario: 'receive' });
  assert.equal((await call('validate', input.policy)).constraints[1].floor, '2100');
  const { wire } = await call('compile', input);
  assert.equal((await call('verify', { ...input, wire })).matches, true);
  assert.equal((await call('verify', { ...input, wire: '' })).matches, false);
  assert.equal((await call('run', { scenario: 'receive' })).verdict, 'guard-failed');
  for (const [name, args] of [
    ['run', { scenario: 'receive', wire }],
    ['compile', { ...input, rpcUrl: 'http://localhost' }],
    ['agent_payment', {}],
    ['jupiter', {}],
  ]) {
    assert.equal((await client.callTool({ name: `uvori_${name}`, arguments: args })).isError, true);
  }
});
