// IPC: skills, agents, rules, plugins, mcp, studio, playbook.

import { ipcMain, shell } from 'electron';
import { join } from 'path';
import os from 'os';
import { execFile } from 'child_process';

import { readProjectRules } from '../modules/rules-reader';
import { readTextFile } from '../modules/safe-fs';
import { scanPromptCandidates } from '../modules/playbook-reader';
import {
  readPlaybook,
  createPromptTemplate,
  updatePromptTemplate,
  deletePromptTemplate,
  dismissPrompt,
} from '../modules/playbook-store';
import { getGlobalSkills, getAllSkills } from '../modules/skills-reader';
import { getGlobalAgents, getProjectAgents } from '../modules/agents-reader';
import { getInstalledPlugins } from '../modules/plugins-reader';
import { getStudioLibrary, getBlueprintDetail, isKnownProjectPath } from '../modules/studio-reader';
import {
  createBlueprint as createStudioBlueprint,
  saveBlueprint,
  deleteBlueprint,
  writeNativeScript,
} from '../modules/studio-writer';
import { compileBlueprint, validateBlueprint, type Blueprint } from '../modules/studio-compiler';
import { createSkill, SkillInput } from '../modules/skills-writer';
import { createAgent, AgentInput } from '../modules/agents-writer';
import { getGlobalMcp } from '../modules/mcp-reader';
import { buildDispatchBgArgs } from '../modules/claude-cli-args';
import { execClaude } from '../modules/claude-cli';
import { claudelensDir } from '../modules/claudelens-dir';
import { IpcResult, PROJECTS_DIR, assertSafeWritePath, claudeEnv, err, handleIpc, ok } from './kit';

// Resolve `<dirname(skillPath)>/<relPath>` and confine it to the skill directory.
// `skillPath` is the skill's SKILL.md absolute path (from the Skill object).
function resolveSkillFile(skillPath: string, relPath: string): string {
  const path = require('path') as typeof import('path');
  if (!relPath || typeof relPath !== 'string' || path.isAbsolute(relPath))
    throw new Error('Invalid relative path');
  const skillDir = path.dirname(skillPath);
  const target = path.resolve(skillDir, relPath);
  return assertSafeWritePath(target, {
    markdownEntityScope: true,
    requireUnder: skillDir,
    allowAnyExtension: true,
  });
}

// The store belongs to ClaudeLens; historical transcripts stay read-only.
// A function, not a constant: the dir depends on useDevClaudelensDir(), which runs
// after the modules are loaded.
const playbookDir = () => join(claudelensDir(), 'playbook');
const playbookHandlers: Record<string, (...args: unknown[]) => Promise<unknown>> = {
  getTemplates: async hash => (await readPlaybook(playbookDir(), hash)).templates,
  getCandidates: hash => scanPromptCandidates(PROJECTS_DIR, playbookDir(), hash),
  create: (hash, input) => createPromptTemplate(playbookDir(), hash, input),
  promote: (hash, input) => createPromptTemplate(playbookDir(), hash, input),
  update: (hash, id, input) => updatePromptTemplate(playbookDir(), hash, id, input),
  delete: (hash, id) => deletePromptTemplate(playbookDir(), hash, id),
  dismiss: (hash, text) => dismissPrompt(playbookDir(), hash, text),
};

// Un projectPath arriva dal renderer: accetta solo i cwd scoperti dal registro
// progetti (con una .claude/workflows/), mai path arbitrari.
function checkedStudioProjectPath(projectPath?: string): string | undefined {
  if (projectPath === undefined || projectPath === null) return undefined;
  if (typeof projectPath !== 'string' || !isKnownProjectPath(projectPath)) {
    throw new Error(`Unknown project path "${projectPath}".`);
  }
  return projectPath;
}

async function runClaudeCommand(args: string[]): Promise<IpcResult<string>> {
  try {
    const { stdout } = await execClaude(args, {
      env: claudeEnv(),
      maxBuffer: 4 * 1024 * 1024,
    });
    return ok(stdout);
  } catch (e: any) {
    if (e?.code === 'ENOENT') return err(`'claude' CLI not found in PATH.`);
    return err(e.stderr || e.message || String(e));
  }
}

function openInTerminal(cwd: string, command: string): void {
  const dir = cwd || os.homedir();

  if (process.platform === 'darwin') {
    // Both values are embedded in an AppleScript double-quoted string, so
    // backslashes and quotes must be escaped or a crafted path/command could
    // break out of the string literal.
    const escapeAppleScript = (s: string): string => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const escapedCwd = escapeAppleScript(dir);
    const escapedCommand = escapeAppleScript(command);
    const script = [
      'tell application "Terminal"',
      `do script "cd \\"${escapedCwd}\\" && ${escapedCommand}"`,
      'activate',
      'end tell',
    ].join('\n');
    execFile('osascript', ['-e', script]);
    return;
  }

  if (process.platform === 'win32') {
    // `start` is a cmd builtin (hence `cmd /c start`); the empty "" is the
    // window title. `start /d <dir>` sets the working directory for the new
    // window, so we avoid the `cd /d "..." && ...` chain — that broke under
    // cmd's quoting rules (the `&&` plus the quotes around the path stopped
    // cmd /k from stripping the outer quotes, yielding "The filename,
    // directory name, or volume label syntax is incorrect").
    // `cmd /k` runs the command and keeps the window open. The command tokens
    // are passed individually so Node doesn't wrap them in a single quoted arg.
    execFile('cmd.exe', ['/c', 'start', '', '/d', dir, 'cmd', '/k', ...command.split(' ')]);
    return;
  }

  // Linux: no single standard terminal, so try common emulators in order and
  // fall through on ENOENT. We pass the working directory via the spawn `cwd`
  // option (and `--working-directory` where supported) to avoid quoting it into
  // the shell command. `exec $SHELL` keeps the window open after the command.
  const shell = process.env.SHELL || 'bash';
  const inner = `${command}; exec ${shell}`;
  const candidates: Array<[string, string[]]> = [
    ['x-terminal-emulator', ['-e', 'bash', '-lc', inner]],
    ['gnome-terminal', ['--working-directory', dir, '--', 'bash', '-lc', inner]],
    ['konsole', ['--workdir', dir, '-e', 'bash', '-lc', inner]],
    ['xfce4-terminal', [`--working-directory=${dir}`, '-x', 'bash', '-lc', inner]],
    ['xterm', ['-e', 'bash', '-lc', inner]],
  ];

  const tryNext = (i: number): void => {
    if (i >= candidates.length) return;
    const [bin, args] = candidates[i];
    const child = execFile(bin, args, { cwd: dir });
    child.on('error', (e: NodeJS.ErrnoException) => {
      // Emulator not installed — try the next one.
      if (e?.code === 'ENOENT') tryNext(i + 1);
    });
  };
  tryNext(0);
}

export function registerEntitiesIpc(): void {
  handleIpc('skills:readFile', async (skillPath: string, relPath: string) => {
    const safePath = resolveSkillFile(skillPath, relPath);
    return await readTextFile(safePath);
  });

  handleIpc('skills:writeFile', async (skillPath: string, relPath: string, content: string) => {
    const fs = require('fs') as typeof import('fs');
    const safePath = resolveSkillFile(skillPath, relPath);
    fs.writeFileSync(safePath, content, 'utf-8');
    return null;
  });

  handleIpc('skills:openFile', async (skillPath: string, relPath: string) => {
    const safePath = resolveSkillFile(skillPath, relPath);
    const error = await shell.openPath(safePath);
    if (error) throw new Error(error);
    return null;
  });
  for (const [name, handler] of Object.entries(playbookHandlers)) {
    handleIpc(`playbook:${name}`, async (...args: unknown[]) => {
      return await handler(...args);
    });
  }

  handleIpc('rules:getByProject', async (realPath: string) => {
    const rules = await readProjectRules(realPath);
    return rules;
  });

  handleIpc('skills:getGlobal', async () => {
    return await getGlobalSkills();
  });

  handleIpc('skills:getAll', async (realPath: string) => {
    return await getAllSkills(realPath);
  });

  handleIpc('agents:getGlobal', async () => {
    return await getGlobalAgents();
  });

  handleIpc('agents:getByProject', async (realPath: string) => {
    return await getProjectAgents(realPath);
  });

  handleIpc('plugins:getAll', async () => {
    return await getInstalledPlugins();
  });

  handleIpc('studio:getAll', async () => {
    return await getStudioLibrary();
  });

  ipcMain.handle('studio:get', async (_event, name: string, projectPath?: string) => {
    try {
      // Global agents feed the design-time "unknown agent" check (warnings only:
      // at runtime the registry also includes the project agents of wherever the
      // workflow is launched).
      const agents = await getGlobalAgents();
      const detail = await getBlueprintDetail(
        name,
        agents.map(a => a.name),
        checkedStudioProjectPath(projectPath)
      );
      return detail ? ok(detail) : err(`Blueprint "${name}" not found`);
    } catch (e) {
      return err(e);
    }
  });

  handleIpc('studio:create', async (input: Blueprint) => {
    return await createStudioBlueprint(input);
  });

  handleIpc(
    'studio:save',
    async (input: Blueprint, fileName?: string, projectPath?: string, expectedSource?: string) => {
      return await saveBlueprint(
        input,
        fileName,
        checkedStudioProjectPath(projectPath),
        expectedSource
      );
    }
  );

  handleIpc('studio:delete', async (name: string, alsoScript?: boolean, projectPath?: string) => {
    deleteBlueprint(name, alsoScript === true, checkedStudioProjectPath(projectPath));
    return null;
  });

  handleIpc(
    'studio:writeScript',
    async (fileName: string, content: string, projectPath?: string, expectedSource?: string) => {
      return await writeNativeScript(
        fileName,
        content,
        checkedStudioProjectPath(projectPath),
        expectedSource
      );
    }
  );

  // In-memory compile+validate of an unsaved draft: feeds the editor's live
  // "compiles to" panel and checks bar without touching disk.
  handleIpc('studio:preview', async (input: Blueprint) => {
    const agents = await getGlobalAgents();
    return {
      script: compileBlueprint(input),
      issues: validateBlueprint(input, { agentTypes: agents.map(a => a.name) }),
    };
  });

  handleIpc('skills:create', async (input: SkillInput, projectPath?: string) => {
    const filePath = createSkill(input, projectPath);
    return { filePath };
  });

  handleIpc('agents:create', async (input: AgentInput, projectPath?: string) => {
    const filePath = createAgent(input, projectPath);
    return { filePath };
  });

  ipcMain.handle(
    'agents:dispatchBg',
    async (_event, cwd: string, prompt: string, name?: string, agent?: string, model?: string) => {
      try {
        const { existsSync, statSync } = await import('fs');
        if (!cwd || !existsSync(cwd) || !statSync(cwd).isDirectory()) {
          return err(
            `Project directory not found on disk: ${cwd}. The project may have been moved or deleted.`
          );
        }

        // Argv validato + prompt dietro `--`, così un valore che inizia con `-`
        // non può iniettare flag nella CLI (issue #90).
        const args = buildDispatchBgArgs({ prompt, name, agent, model });

        await execClaude(args, { cwd, env: claudeEnv() });

        return ok(null);
      } catch (e: any) {
        if (e?.code === 'ENOENT') {
          return err(`'claude' CLI not found in PATH, or working directory missing (${cwd}).`);
        }
        return err(e.stderr || e.message || String(e));
      }
    }
  );

  ipcMain.handle('agents:deleteBg', async (_event, id: string) => {
    return runClaudeCommand(['rm', id]);
  });

  ipcMain.handle('agents:stopBg', async (_event, id: string) => {
    return runClaudeCommand(['stop', id]);
  });

  ipcMain.handle('agents:respawnBg', async (_event, id: string) => {
    return runClaudeCommand(['respawn', id]);
  });

  handleIpc('agents:attachBg', async (cwd: string, id: string) => {
    openInTerminal(cwd || os.homedir(), `claude attach ${id}`);
    return null;
  });

  handleIpc('mcp:getGlobal', async () => {
    return await getGlobalMcp();
  });
}
