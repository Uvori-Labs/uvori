#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { command } from './commands.js';
import { draftSchema, policySchema } from './policy.js';
import { example, scenarioSchema } from './scenarios.js';
import { paymentSchema, planAgentPayment } from './agent.js';
import { fromJupiterBuild, swapSchema } from './jupiter.js';

const server = new McpServer({ name: 'uvori', version: '0.2.0' });
const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const request = z.strictObject({ policy: policySchema, draft: draftSchema });
const json = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });

server.registerTool(
  'uvori_validate',
  {
    description: 'Normalize a Solana policy. No transaction is authorized or executed.',
    inputSchema: policySchema,
    annotations,
  },
  async (input) => json(await command('validate', input)),
);
server.registerTool(
  'uvori_compile',
  {
    description: 'Add guard instructions to a draft. Returns unsigned bytes only.',
    inputSchema: request,
    annotations,
  },
  async (input) => json(await command('compile', input)),
);
server.registerTool(
  'uvori_verify',
  {
    description:
      'Compare message bytes against an independently trusted draft and policy. Does not verify signatures.',
    inputSchema: request.extend({ wire: z.string().max(5500) }),
    annotations,
  },
  async (input) => json(await command('verify', input)),
);
server.registerTool(
  'uvori_example',
  {
    description: 'Return a fixed local example policy and draft with public fixture addresses.',
    inputSchema: scenarioSchema,
    annotations,
  },
  (input) => json(example(input)),
);
let busy = false;
server.registerTool(
  'uvori_run',
  {
    description: 'Run a built-in scenario in local LiteSVM with synthetic balances. No remote execution.',
    inputSchema: scenarioSchema,
    annotations,
  },
  async (input) => {
    if (busy) throw Error('Sandbox busy');
    busy = true;
    try {
      return json(await command('run', input));
    } catch {
      throw Error('Local scenario unavailable; check parameters, Python and pinned fixtures');
    } finally {
      busy = false;
    }
  },
);
server.registerTool(
  'uvori_agent_payment',
  {
    description:
      'Preview a SOL payment with a supplied Swig v2 public snapshot. Does not create or sign a grant.',
    inputSchema: paymentSchema,
    annotations,
  },
  async (input) => json(await planAgentPayment(input)),
);
server.registerTool(
  'uvori_jupiter',
  {
    description:
      'Guard a supplied Jupiter v2 ExactIn build offline. Does not fetch a quote or certify the route.',
    inputSchema: z.strictObject({ intent: swapSchema, build: z.record(z.string(), z.unknown()) }),
    annotations,
  },
  async ({ intent, build }) => json(await fromJupiterBuild(intent, build)),
);

await server.connect(new StdioServerTransport());
