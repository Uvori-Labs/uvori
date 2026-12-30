import { z } from 'zod';
import { compile, normalize, verify } from './index.js';
import { runExample } from './sandbox.js';

const request = z.strictObject({ policy: z.unknown(), draft: z.unknown() });
export const commands = ['validate', 'compile', 'verify', 'run'] as const;
export type Command = (typeof commands)[number];

// JSON.parse alone silently accepts duplicate policy keys, keeping only the last.
export function parseJson(text: string): unknown {
  const value: unknown = JSON.parse(text);
  const objects: Set<string>[] = [];
  for (const [token] of text.matchAll(/"(?:\\.|[^"\\])*"\s*:?|[{}]/g)) {
    if (token === '{') objects.push(new Set());
    else if (token === '}') objects.pop();
    else if (token.endsWith(':')) {
      const key: string = JSON.parse(token.slice(0, -1));
      const keys = objects.at(-1)!;
      if (keys.has(key)) throw Error('Duplicate JSON property');
      keys.add(key);
    }
  }
  return value;
}

export async function command(name: Command, input: unknown) {
  switch (name) {
    case 'validate': {
      const { policy, accounts, deadline } = normalize(input);
      return {
        policy,
        constraints: accounts.map(({ asset, before, floor, ruleIds }) => ({
          asset,
          before: before?.toString(),
          floor: floor?.toString(),
          ruleIds,
        })),
        expiresAt: deadline?.slot.toString(),
      };
    }
    case 'compile': {
      const { policy, draft } = request.parse(input);
      return compile(policy, draft);
    }
    case 'verify': {
      const { policy, draft, wire } = request.extend({ wire: z.string() }).parse(input);
      return { matches: verify(policy, draft, wire) };
    }
    case 'run':
      return runExample(input);
  }
}
