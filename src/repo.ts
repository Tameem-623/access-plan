import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { Repo, RepoFile } from './types.ts';

const pexec = promisify(execFile);

/** Directories never worth scanning (or that hold provider binaries / state). */
const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'vendor', 'dist', 'build', 'out', 'target', '.next', '.nuxt',
  '.venv', 'venv', '__pycache__', '.cache', 'coverage', '.turbo',
]);
/** .terraform, .terraform-<workspace>, ... hold downloaded providers and local state. */
const SKIP_DIR_RE = /^\.terraform/;
/** State files and key material can hold secret values: never read them. */
const SKIP_FILE_RE = /(\.tfstate(\.backup)?$|errored\.tfstate$|\.tfplan$|^tfplan|\.pem$|\.key$|\.p12$|\.pfx$|\.jks$|id_rsa|\.lock$|\.lock\.hcl$|package-lock\.json$|pnpm-lock\.yaml$|yarn\.lock$|\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|woff2?|ttf|mp4|mov|bin|exe|dylib|so)$)/i;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_FILES = 5000;

export function readRepoFiles(root: string): RepoFile[] {
  const files: RepoFile[] = [];
  const walk = (dir: string) => {
    if (files.length >= MAX_FILES) return;
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || SKIP_DIR_RE.test(e.name)) continue;
        walk(full);
      } else if (e.isFile()) {
        if (SKIP_FILE_RE.test(e.name)) continue;
        let size = 0;
        try {
          size = statSync(full).size;
        } catch {
          continue;
        }
        if (size > MAX_FILE_BYTES) continue;
        const buf = readFileSync(full);
        if (buf.includes(0)) continue; // binary
        files.push({ path: relative(root, full).split('\\').join('/'), content: buf.toString('utf8') });
        if (files.length >= MAX_FILES) return;
      }
    }
  };
  walk(root);
  return files;
}

/** owner/repo from a GitHub remote URL. */
export function parseGitHubRemote(url: string): string | undefined {
  const m = url.trim().match(/github\.com[:/]+([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  return m ? `${m[1]}/${m[2]}` : undefined;
}

async function git(root: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await pexec('git', ['-C', root, ...args], { timeout: 10_000 });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

export async function loadLocalRepo(path: string): Promise<Repo> {
  const root = resolve(path);
  if (!existsSync(root)) throw new Error(`repo path not found: ${path}`);
  const remote = await git(root, ['remote', 'get-url', 'origin']);
  const slug = remote ? parseGitHubRemote(remote) : undefined;
  const head = await git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  return {
    name: slug ?? basename(root),
    root,
    slug,
    defaultBranch: head?.replace(/^origin\//, ''),
    files: readRepoFiles(root),
  };
}

/** Shallow, read-only clone of owner/repo via gh into a temp dir. */
export async function loadRemoteRepo(slug: string): Promise<Repo> {
  const dir = mkdtempSync(join(tmpdir(), 'access-plan-'));
  const dest = join(dir, slug.replace('/', '__'));
  try {
    await pexec('gh', ['repo', 'clone', slug, dest, '--', '--depth', '1', '--quiet'], { timeout: 120_000 });
  } catch (e) {
    throw new Error(`could not clone ${slug} with gh (do you have read access?): ${(e as Error).message.split('\n')[0]}`);
  }
  const repo = await loadLocalRepo(dest);
  return { ...repo, name: slug, slug };
}

export const looksLikeSlug = (s: string) => /^[\w.-]+\/[\w.-]+$/.test(s) && !existsSync(s);

export async function loadRepo(spec: string): Promise<Repo> {
  return looksLikeSlug(spec) ? loadRemoteRepo(spec) : loadLocalRepo(spec);
}
