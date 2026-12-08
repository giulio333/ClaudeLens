// IPC: memory, claudeMd, markdownFile, notes.

import { ipcMain } from 'electron';
import { join } from 'path';

import { listProjectsWithMemory, readMemory } from '../modules/memory-reader';
import { createTopic, updateTopic, deleteTopic, TopicInput } from '../modules/memory-writer';
import {
  readGlobalClaudeMd,
  getClaudeMdHierarchy,
  writeClaudeMdFile,
} from '../modules/claude-md-reader';
import { readSessionNotes, writeSessionNotes } from '../modules/notes-store';
import { claudelensDir } from '../modules/claudelens-dir';
import { resolveRealPath, CLAUDE_DIR } from '../utils';
import {
  CLAUDE_MD_BASENAMES,
  IpcResult,
  PROJECTS_DIR,
  assertKnownProjectRoot,
  assertSafeWritePath,
  assertValidFilename,
  err,
  handleIpc,
  ok,
  projectDir,
} from './kit';

// Serializza MemoryData (Map non è trasferibile via IPC)
function serializeMemoryData(md: Awaited<ReturnType<typeof readMemory>>) {
  return {
    index: md.index,
    topics: Object.fromEntries(md.topics),
    memoryMd: md.memoryMd,
    projectLevelIndex: md.projectLevelIndex,
    projectLevelTopics: Object.fromEntries(md.projectLevelTopics),
    projectLevelMemoryMd: md.projectLevelMemoryMd,
  };
}

// The session scratchpad: ClaudeLens's own state, one Markdown file per session.
const notesDir = () => join(claudelensDir(), 'notes');

export function registerMemoryIpc(): void {
  // IPC Handlers
  ipcMain.handle(
    'memory:listProjects',
    async (): Promise<IpcResult<Array<{ hash: string; realPath: string }>>> => {
      try {
        const hashes = await listProjectsWithMemory(PROJECTS_DIR);
        const projects = hashes.map(hash => ({
          hash,
          realPath: resolveRealPath(PROJECTS_DIR, hash),
        }));
        return ok(projects);
      } catch (e) {
        return err(e);
      }
    }
  );

  handleIpc('memory:getProject', async (hash: string) => {
    const projectPath = projectDir(hash);
    const realPath = resolveRealPath(PROJECTS_DIR, hash);
    const md = await readMemory(projectPath, realPath);
    return serializeMemoryData(md);
  });

  handleIpc('claudeMd:getGlobal', async () => {
    return await readGlobalClaudeMd(CLAUDE_DIR);
  });

  handleIpc('claudeMd:getHierarchy', async (realPath: string) => {
    assertKnownProjectRoot(realPath);
    return await getClaudeMdHierarchy(realPath);
  });

  handleIpc('claudeMd:writeGlobal', async (content: string) => {
    writeClaudeMdFile(join(CLAUDE_DIR, 'CLAUDE.md'), content);
    return null;
  });

  handleIpc('claudeMd:writeFile', async (filePath: string, content: string) => {
    const safePath = assertSafeWritePath(filePath, {
      allowedBasenames: CLAUDE_MD_BASENAMES,
      claudeMdScope: true,
    });
    writeClaudeMdFile(safePath, content);
    return null;
  });

  handleIpc('markdownFile:write', async (filePath: string, content: string) => {
    const fs = require('fs') as typeof import('fs');
    const safePath = assertSafeWritePath(filePath, {
      markdownEntityScope: true,
    });
    const dir = require('path').dirname(safePath) as string;
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(safePath, content, 'utf-8');
    return null;
  });

  handleIpc('markdownFile:delete', async (filePath: string, opts?: { pruneEmptyDir?: boolean }) => {
    const fs = require('fs') as typeof import('fs');
    const path = require('path') as typeof import('path');
    const safePath = assertSafeWritePath(filePath, {
      markdownEntityScope: true,
    });
    if (fs.existsSync(safePath)) fs.rmSync(safePath);
    // Per le skill (skills/<name>/SKILL.md) rimuovi la cartella contenitore se resta vuota.
    // Guard: prune solo una sottocartella di skills/ (basename del parent === 'skills'),
    // mai una root come la home o CLAUDE_DIR se per qualche motivo il .md vi stesse dentro.
    if (opts?.pruneEmptyDir) {
      const dir = path.dirname(safePath);
      const parent = path.dirname(dir);
      const prunable = path.basename(parent) === 'skills' || path.basename(parent) === 'agents';
      if (prunable && fs.existsSync(dir) && fs.readdirSync(dir).length === 0)
        fs.rmSync(dir, { recursive: false });
    }
    return null;
  });

  handleIpc('claudeMd:deleteGlobal', async () => {
    const fs = require('fs') as typeof import('fs');
    const target = join(CLAUDE_DIR, 'CLAUDE.md');
    if (fs.existsSync(target)) fs.rmSync(target);
    return null;
  });

  handleIpc('claudeMd:deleteFile', async (filePath: string) => {
    const fs = require('fs') as typeof import('fs');
    const safePath = assertSafeWritePath(filePath, {
      allowedBasenames: CLAUDE_MD_BASENAMES,
      claudeMdScope: true,
    });
    if (fs.existsSync(safePath)) fs.rmSync(safePath);
    return null;
  });
  handleIpc('notes:get', async (sessionId: string) => {
    return await readSessionNotes(notesDir(), sessionId);
  });
  handleIpc('notes:save', async (sessionId: string, text: string) => {
    return await writeSessionNotes(notesDir(), sessionId, text);
  });

  handleIpc('memory:createTopic', async (hash: string, input: TopicInput) => {
    const memoryDir = join(projectDir(hash), 'memory');
    const filename = createTopic(memoryDir, input);
    return { filename };
  });

  handleIpc('memory:updateTopic', async (hash: string, filename: string, input: TopicInput) => {
    assertValidFilename(filename);
    const memoryDir = join(projectDir(hash), 'memory');
    updateTopic(memoryDir, filename, input);
    return null;
  });

  handleIpc('memory:deleteTopic', async (hash: string, filename: string) => {
    assertValidFilename(filename);
    const memoryDir = join(projectDir(hash), 'memory');
    deleteTopic(memoryDir, filename);
    return null;
  });
}
