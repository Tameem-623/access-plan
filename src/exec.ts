import { execFile } from 'node:child_process';
import type { Exec } from './types.ts';

/** Run a CLI without a shell. Output is returned to the caller, never logged:
 * checks only parse it for permissions, and must not echo secret values. */
export const realExec: Exec = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        timeout: opts.timeoutMs ?? 30_000,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, ...opts.env, CLOUDSDK_CORE_DISABLE_PROMPTS: '1', GH_PROMPT_DISABLED: '1', AWS_PAGER: '' },
      },
      (err, stdout, stderr) => {
        const e = err as (NodeJS.ErrnoException & { code?: string | number }) | null;
        resolve({
          ok: !e,
          code: e ? (typeof e.code === 'number' ? e.code : null) : 0,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          missing: e?.code === 'ENOENT',
        });
      },
    );
  });

/** Exec that never runs anything (for --offline and tests). */
export const offlineExec: Exec = async () => ({ ok: false, code: null, stdout: '', stderr: 'offline', missing: true });

export function firstLine(s: string): string {
  return (s.split('\n').find((l) => l.trim()) ?? '').trim().slice(0, 200);
}
