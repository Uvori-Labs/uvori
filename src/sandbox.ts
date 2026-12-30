import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { baseline, compile } from './compiler.js';
import { example, scenarios } from './scenarios.js';

const local = (name: string) => fileURLToPath(new URL(`../${name}`, import.meta.url));
const python = local(process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
type State = {
  source: { owner: string; delegate: string | null; amount: string };
  destination: State['source'];
  walletLamports: string;
  poolLamports: string;
  payerLamports: string;
};
type Outcome = {
  ok: boolean;
  error: string | null;
  failedInstruction: number | null;
  bytes: number;
  cu: number;
  fee: string;
  logs: string[];
  before: State;
  after: State;
};

export function executeLocal(wires: string[]): Promise<Outcome[]> {
  return new Promise((resolve, reject) => {
    const worker = execFile(
      python,
      ['-I', local('tools/svm.py')],
      {
        timeout: 30000,
        maxBuffer: 4_000_000,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) return reject(error);
        try {
          const rows: Outcome[] = JSON.parse(stdout);
          if (rows.length !== wires.length) throw Error('Incomplete SVM results');
          resolve(rows);
        } catch (err) {
          reject(err);
        }
      },
    );
    worker.stdin?.on('error', reject);
    worker.stdin?.end(JSON.stringify(wires));
  });
}

export async function runExample(options: unknown) {
  const { draft, policy } = example(options);
  const plain = baseline(draft);
  const guarded = compile(policy, draft);
  const [normal, protectedRun] = await executeLocal([plain.wire, guarded.wire]);
  if (!normal || !protectedRun) throw Error('Missing result');
  const failed =
    protectedRun.failedInstruction === null ? null : guarded.steps[protectedRun.failedInstruction];
  const verdict = protectedRun.ok
    ? 'passed'
    : !normal.ok || !failed || failed.phase === 'operation'
      ? 'execution-error'
      : 'guard-failed';
  return {
    environment: 'local-litesvm',
    verdict,
    failed,
    policy,
    draft,
    normal,
    protected: protectedRun,
    coverage: guarded.coverage,
    steps: guarded.steps,
  };
}

export async function benchmark() {
  const rows = [];
  for (const scenario of scenarios) {
    const { normal, protected: guarded, verdict, failed } = await runExample({ scenario });
    rows.push({
      scenario,
      verdict,
      check: failed?.label,
      baseBytes: normal.bytes,
      guardedBytes: guarded.bytes,
      baseCU: normal.cu,
      guardedCU: guarded.cu,
      feeLamports: guarded.fee,
    });
  }
  return rows;
}
