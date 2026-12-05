import { join } from 'node:path';
import { readRepoFiles } from '../src/repo.ts';
import type { Exec, ExecResult, Repo } from '../src/types.ts';

export const FIXTURES = join(import.meta.dirname, 'fixtures');

export function fixture(name: string, slug?: string): Repo {
  const root = join(FIXTURES, name);
  return { name: slug ?? name, root, slug, defaultBranch: 'main', files: readRepoFiles(root) };
}

/** Exec mock: map "cmd arg arg" prefixes to results. Unmatched calls fail like a missing binary. */
export function mockExec(routes: [string | RegExp, Partial<ExecResult> | ((args: string[]) => Partial<ExecResult>)][]): Exec & { calls: string[] } {
  const calls: string[] = [];
  const fn = (async (cmd: string, args: string[]) => {
    const line = [cmd, ...args].join(' ');
    calls.push(line);
    for (const [pat, res] of routes) {
      if (typeof pat === 'string' ? line.startsWith(pat) : pat.test(line)) {
        const r = typeof res === 'function' ? res(args) : res;
        return { ok: true, code: 0, stdout: '', stderr: '', ...r };
      }
    }
    return { ok: false, code: null, stdout: '', stderr: 'not mocked', missing: true };
  }) as Exec & { calls: string[] };
  fn.calls = calls;
  return fn;
}

export const json = (x: unknown) => JSON.stringify(x);
