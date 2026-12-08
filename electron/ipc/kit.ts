// What every IPC handler shares: the `{ data, error }` envelope, the ~/.claude
// paths and the checks on what the renderer sends.

import { ipcMain } from 'electron';
import { basename, delimiter, isAbsolute, join, sep } from 'path';
import os from 'os';

import { type SessionSource } from '../modules/session-reader';
import { claudeExtraDirs } from '../modules/claude-executable';
import { resolveRealPath, hasResolvedCwd, canonicalize, CLAUDE_DIR } from '../utils';

export const PROJECTS_DIR = join(CLAUDE_DIR, 'projects');
export const TASKS_DIR = join(CLAUDE_DIR, 'tasks');
export const PLANS_DIR = join(CLAUDE_DIR, 'plans');
// Registry dei team di agenti: i config.json cambiano quando i membri joinano
// (prima ancora che esistano transcript), quindi va osservato anche lui.
export const TEAMS_DIR = join(CLAUDE_DIR, 'teams');
// installed_plugins.json: rinfresca la sezione Plugins su install/update/remove
// (la cache dei plugin cambia spesso e non va osservata interamente).
export const INSTALLED_PLUGINS_FILE = join(CLAUDE_DIR, 'plugins', 'installed_plugins.json');
export const SYNCED_PLUGINS_DIR = join(CLAUDE_DIR, 'plugins', 'synced');

export type IpcResult<T> = { data: T | null; error: string | null };

// Un hash di progetto è il nome di una cartella figlia diretta di PROJECTS_DIR:
// rifiuta separatori/traversal per impedire operazioni fuori da PROJECTS_DIR.
export function assertValidHash(hash: string): void {
  if (
    typeof hash !== 'string' ||
    hash.length === 0 ||
    hash === '.' ||
    hash === '..' ||
    hash.includes('/') ||
    hash.includes('\\') ||
    hash.includes('\0')
  ) {
    throw new Error(`Invalid project hash: ${JSON.stringify(hash)}`);
  }
}

// Valida l'hash e costruisce il path della cartella progetto in un colpo solo,
// così nessun handler può dimenticare la validazione (vedi #13).
export function projectDir(hash: string): string {
  assertValidHash(hash);
  return join(PROJECTS_DIR, hash);
}

export const CLAUDE_MD_BASENAMES: ReadonlySet<string> = new Set(['CLAUDE.md', 'CLAUDE.local.md']);

// Un filename fornito dal renderer dev'essere un singolo segmento (no traversal):
// gli handler memory/sessions lo concatenano a un dir di progetto già validato.
export function assertValidFilename(filename: string): void {
  if (
    typeof filename !== 'string' ||
    filename.length === 0 ||
    filename === '.' ||
    filename === '..' ||
    filename !== basename(filename) ||
    filename.includes('\\') ||
    filename.includes('\0')
  ) {
    throw new Error(`Invalid filename: ${JSON.stringify(filename)}`);
  }
}

interface SafeWritePathOptions {
  allowedBasenames?: ReadonlySet<string>;
  // I CLAUDE.md di progetto possono stare fuori dalla home (realPath = cwd letto dal .jsonl),
  // quindi il containment nella home si applica solo ai path sotto ~/.claude (markdownFile:*).
  // Gli agenti/skill di progetto vivono in {projectPath}/.claude/agents|skills/, fuori da CLAUDE_DIR
  // ma sempre sotto home — quindi markdownFile:* usa requireUnderHome.
  requireUnderHome?: boolean;
  // Confinamento più stretto a una directory specifica.
  requireUnder?: string;
  // Per markdownFile:*: accetta solo path sotto ~/.claude (global agents/skills/
  // plans/CLAUDE.md) oppure dentro un segmento `{progetto}/.claude/agents|skills/`
  // (entità di progetto). Blocca qualunque altro .md sotto la home (es. un README
  // di progetto), restringendo il blast radius all'invariante ~/.claude + .claude/.
  markdownEntityScope?: boolean;
  // Skip the `.md`-only basename check. Used by skills:* file IPC, which edits
  // arbitrary supporting files (scripts, json, …) confined via `requireUnder`.
  allowAnyExtension?: boolean;
}

// Valida un path fornito dal renderer prima di scriverci/cancellarlo (vedi #14):
// dev'essere assoluto, normalizzato (collassa `..`/`.`) e con un basename ammesso
// (allowlist) oppure `.md`; opzionalmente contenuto nella home. Ritorna il path normalizzato.
export function assertSafeWritePath(filePath: string, opts: SafeWritePathOptions = {}): string {
  if (!filePath || typeof filePath !== 'string') throw new Error('Missing filePath');
  if (!isAbsolute(filePath)) throw new Error('Path must be absolute');
  // Canonicalize (resolve symlinks of the deepest existing ancestor) so a planted
  // symlink can't make a lexically-in-bounds path write/delete outside the base.
  const resolved = canonicalize(filePath);
  // Canonicalize the comparison bases too, so a symlinked home / ~/.claude
  // (common on macOS) doesn't make a legitimately-in-bounds canonical path fail.
  if (opts.requireUnderHome) {
    const home = canonicalize(os.homedir());
    if (resolved !== home && !resolved.startsWith(home + sep)) {
      throw new Error('Path must be under home directory');
    }
  }
  if (opts.requireUnder) {
    const baseDir = canonicalize(opts.requireUnder);
    if (resolved !== baseDir && !resolved.startsWith(baseDir + sep)) {
      throw new Error(`Path must be under ${baseDir}`);
    }
  }
  if (opts.markdownEntityScope) {
    const claudeDir = canonicalize(CLAUDE_DIR);
    const underClaude = resolved === claudeDir || resolved.startsWith(claudeDir + sep);
    // Project-scoped agents/skills live at {projectRealPath}/.claude/(agents|skills)/…
    const inProjectEntityDir =
      resolved.includes(`${sep}.claude${sep}agents${sep}`) ||
      resolved.includes(`${sep}.claude${sep}skills${sep}`);
    if (!underClaude && !inProjectEntityDir) {
      throw new Error('Path must be under ~/.claude or a project .claude/agents|skills directory');
    }
  }
  const base = basename(resolved);
  if (opts.allowedBasenames) {
    if (!opts.allowedBasenames.has(base)) throw new Error(`Refusing to write file: ${base}`);
  } else if (!opts.allowAnyExtension && !base.toLowerCase().endsWith('.md')) {
    throw new Error('Only .md files are allowed');
  }
  return resolved;
}

export function ok<T>(data: T): IpcResult<T> {
  return { data, error: null };
}

export function err<T>(e: unknown): IpcResult<T> {
  return { data: null, error: e instanceof Error ? e.message : String(e) };
}

// Registers a handler that answers the `{ data, error }` envelope: what `fn`
// returns is the data, what it throws is the error. A handler that needs the
// event, or answers an error without throwing, calls `ipcMain.handle` itself.
export function handleIpc<A extends unknown[], T>(
  channel: string,
  fn: (...args: A) => T | Promise<T>
): void {
  ipcMain.handle(channel, async (_event, ...args: unknown[]) => {
    try {
      return ok(await fn(...(args as A)));
    } catch (e) {
      return err(e);
    }
  });
}

// Build the env for spawning the `claude` CLI. A GUI-launched app may not inherit
// the user's interactive-shell PATH, so we prepend common install locations using
// the platform path delimiter (':' on Unix, ';' on Windows). `~/.claude/local` is
// where the CLI's own `migrate-installer` puts it and is prepended everywhere;
// the FHS-ish dirs are Unix-only (on Windows the CLI lands on the user PATH, as
// `claude.cmd` from npm or `claude.exe` in `%USERPROFILE%\.local\bin`).
// The same list, in the same order, is where the SDK chat looks for a `claude`
// when its bundled CLI is missing (#289), so the two cannot disagree.
export function claudeEnv(): NodeJS.ProcessEnv {
  const PATH = [...claudeExtraDirs(), process.env.PATH || ''].filter(Boolean).join(delimiter);
  return { ...process.env, PATH };
}

// Where a session's files live, for the SDK-backed readers. `projectDir` lets
// them fingerprint the transcript (mtime+size) and skip a re-read when nothing
// changed; `cwd` is the SDK's `dir` hint, which spares it a scan of every
// project dir in ~/.claude. NB `dir` wants the project's REAL cwd, not
// ~/.claude/projects/<hash> — hence resolveRealPath. `projectDir(hash)` also
// validates the hash.
export function sessionSource(hash: string): SessionSource {
  return { projectDir: projectDir(hash), cwd: resolveRealPath(PROJECTS_DIR, hash) };
}

// Names the `projects/<hash>` folders a purge plan would delete — the rows that
// tell the user WHICH projects are going, and the count the guard refuses on.
//
// `resolveRealPath` never fails: when no transcript yields a cwd it falls back to
// `hashToPath`, which is lossy (`/` and `.` both collapse to `-`, so the inverse
// is a guess). `hasResolvedCwd` is what separates the two, and here the
// difference matters more than anywhere else: a guessed path would put a
// plausible, possibly wrong project name on a row in a deletion dialog. Unnamed
// is honest; misnamed is what #224 was.
export function resolveProjectPathForPlan(hash: string): string | null {
  const path = resolveRealPath(PROJECTS_DIR, hash);
  return hasResolvedCwd(hash) ? path : null;
}
