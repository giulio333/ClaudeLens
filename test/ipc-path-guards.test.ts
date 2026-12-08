import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, realpathSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

// The renderer sends absolute paths to write and delete Markdown: entity files,
// plans, CLAUDE.md. The guard used to anchor on $HOME, which refused every
// project in /opt, /srv or on a mounted volume (#256) and still let any
// `.claude/agents/` folder under the home through. It now asks the projects
// registry, as the writers do. Everything here lives under the OS temp dir —
// outside $HOME — on purpose. CLAUDE_DIR is read when utils loads, so the env
// var is set before the import.
const configDir = realpathSync(mkdtempSync(join(tmpdir(), 'cl-guard-cfg-')));
process.env.CLAUDE_CONFIG_DIR = configDir;

const { assertSafeWritePath, assertKnownProjectRoot } = await import('../electron/ipc/kit');
const { encodeProjectHash, invalidateCwdCache } = await import('../electron/utils');

afterAll(() => {
  delete process.env.CLAUDE_CONFIG_DIR;
  rmSync(configDir, { recursive: true, force: true });
});

/** Files `cwd` under `<configDir>/projects/<hash>/` the way a session would. */
function registerProject(cwd: string): void {
  const hashDir = join(configDir, 'projects', encodeProjectHash(cwd));
  mkdirSync(hashDir, { recursive: true });
  writeFileSync(join(hashDir, 'session.jsonl'), `${JSON.stringify({ cwd })}\n`);
}

const ENTITY = { markdownEntityScope: true } as const;

let proj: string;
let stranger: string;

beforeEach(() => {
  invalidateCwdCache();
  rmSync(join(configDir, 'projects'), { recursive: true, force: true });
  proj = realpathSync(mkdtempSync(join(tmpdir(), 'cl-guard-proj-')));
  stranger = realpathSync(mkdtempSync(join(tmpdir(), 'cl-guard-other-')));
  registerProject(proj);
});

afterEach(() => {
  rmSync(proj, { recursive: true, force: true });
  rmSync(stranger, { recursive: true, force: true });
});

describe('markdown entity files', () => {
  it('accepts an agent of a known project outside $HOME', () => {
    const file = join(proj, '.claude', 'agents', 'reviewer.md');
    expect(assertSafeWritePath(file, ENTITY)).toBe(file);
  });

  it('accepts a file under the Claude config dir', () => {
    const file = join(configDir, 'plans', 'a-plan.md');
    expect(assertSafeWritePath(file, ENTITY)).toBe(file);
  });

  it('refuses an agent folder in a project the registry does not know', () => {
    const file = join(stranger, '.claude', 'agents', 'reviewer.md');
    expect(() => assertSafeWritePath(file, ENTITY)).toThrow(/project ClaudeLens knows/);
  });

  it('refuses a Markdown file of a known project outside .claude/agents|skills', () => {
    expect(() => assertSafeWritePath(join(proj, 'README.md'), ENTITY)).toThrow();
  });

  it('refuses a traversal out of a known project entity folder', () => {
    const file = join(proj, '.claude', 'skills', '..', '..', '..', 'escape.md');
    expect(() => assertSafeWritePath(file, ENTITY)).toThrow();
  });
});

describe('project CLAUDE.md files', () => {
  const SCOPE = { claudeMdScope: true, allowedBasenames: new Set(['CLAUDE.md']) } as const;

  it('accepts CLAUDE.md at the root of a known project and in a subfolder', () => {
    expect(assertSafeWritePath(join(proj, 'CLAUDE.md'), SCOPE)).toBe(join(proj, 'CLAUDE.md'));
    const nested = join(proj, 'packages', 'api', 'CLAUDE.md');
    expect(assertSafeWritePath(nested, SCOPE)).toBe(nested);
  });

  it('refuses a CLAUDE.md outside every known project', () => {
    expect(() => assertSafeWritePath(join(stranger, 'CLAUDE.md'), SCOPE)).toThrow(
      /project ClaudeLens knows/
    );
  });
});

describe('assertKnownProjectRoot', () => {
  it('accepts a project the registry knows and refuses any other folder', () => {
    expect(() => assertKnownProjectRoot(proj)).not.toThrow();
    expect(() => assertKnownProjectRoot(stranger)).toThrow(/Unknown project path/);
    expect(() => assertKnownProjectRoot(join(proj, 'sub'))).toThrow(/Unknown project path/);
  });
});
