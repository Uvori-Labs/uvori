#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { command, commands, parseJson, type Command } from './commands.js';
import { example, scenarios } from './scenarios.js';
import { benchmark } from './sandbox.js';

const [name, arg, amount, limit] = process.argv.slice(2);
const usage = `uvori validate|compile|verify|agent-payment|jupiter <file.json|->
uvori example|run <${scenarios.join('|')}> [amount] [limit]
uvori bench`;

async function main() {
  if (name === 'bench') return benchmark();
  if (name === 'example') return example({ scenario: arg, amount, limit });
  if (name === 'run') return command(name, { scenario: arg, amount, limit });
  if (!arg || (!commands.includes(name as Command) && name !== 'agent-payment' && name !== 'jupiter'))
    throw Error(usage);
  const data = parseJson(readFileSync(arg === '-' ? 0 : arg, 'utf8').replace(/^\uFEFF/, ''));
  if (name === 'jupiter') {
    const { buildJupiterSwap, swapSchema } = await import('./jupiter.js');
    return buildJupiterSwap(swapSchema.parse(data));
  }
  if (name === 'agent-payment') {
    const { planAgentPayment, paymentSchema } = await import('./agent.js');
    return planAgentPayment(paymentSchema.parse(data));
  }
  return command(name as Command, data);
}

try {
  const output = await main();
  console.log(JSON.stringify(output, null, 2));
  if ('matches' in output && !output.matches) process.exitCode = 2;
  if ('verdict' in output && output.verdict === 'execution-error') process.exitCode = 2;
} catch (err) {
  console.error(err instanceof Error ? err.message : 'Command failed');
  process.exitCode = 1;
}
