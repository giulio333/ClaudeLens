import { promises as fs } from 'fs';
import { basename } from 'path';
import {
  groupToolCalls,
  indexToolResults,
  mergeTouchedFiles,
  touchedFiles,
  writeAction,
  type FileChangeSource,
  type TouchedFile,
} from '../shared/file-activity';
import { getSessionList, type SessionSummary } from './cost-tracker';
import { listProjectSessionFiles } from './session-files';
import { parseChatSessionText } from './session-reader';
import { readTextFile } from './safe-fs';

export interface FileHistoryTurn {
  messageUuid: string;
  timestamp: string;
  file: TouchedFile;
  missingDiff: boolean;
}

export interface FileHistorySession {
  session: SessionSummary;
  turns: FileHistoryTurn[];
  otherFiles: number;
}

export interface FileHistory {
  sessions: FileHistorySession[];
  unreadable: number;
}

interface SessionIndex {
  stamp: string;
  files: Map<string, FileHistoryTurn[]>;
}

interface ProjectIndex {
  files: Map<string, SessionIndex>;
  refreshing?: Promise<{ unreadable: number; summaries: SessionSummary[] }>;
}

const PROJECT_CACHE_LIMIT = 4;
const projects = new Map<string, ProjectIndex>();

// Transcript paths are data: only compare them with the resolved project root.
// Neither the requested file nor a path from a tool call is opened here.
function projectRelative(path: string, root: string): string | null {
  const posix = path.replace(/\\/g, '/');
  const base = root.replace(/\\/g, '/').replace(/\/+$/, '');
  const absolute = posix.startsWith('/') || /^[a-z]:/i.test(posix);
  const local = absolute ? posix.slice(base.length + 1) : posix;
  const windows = /^[a-z]:\//i.test(base) || base.startsWith('//');
  const key = (part: string) => (windows ? part.toLowerCase() : part);
  if (absolute && !key(posix).startsWith(key(base + '/'))) return null;
  const parts = local.split('/').filter(p => p && p !== '.');
  return !parts.length || parts.includes('..') ? null : key(parts.join('/'));
}

function recordedDiff(source: FileChangeSource): FileChangeSource | null {
  if (source.kind === 'bash') {
    // The individual file has its own hunks. The command's result may contain
    // stdout and diffs for several other files, which the index never needs.
    return source.file?.hunks.length
      ? { ...source, group: { use: { ...source.group.use, input: {} }, result: null } }
      : null;
  }
  const { use, result } = source.group;
  if (!result) return null;
  const { old_string, new_string, edits, content } = use.input;
  let input: Record<string, unknown> = {};
  if (!result.patch?.length) {
    if (use.name === 'Edit' && typeof old_string === 'string' && typeof new_string === 'string') {
      input = { old_string, new_string };
    } else if (use.name === 'MultiEdit' && Array.isArray(edits)) {
      const pairs = edits.filter(
        change => typeof change?.old_string === 'string' && typeof change?.new_string === 'string'
      );
      if (!pairs.length) return null;
      input = { edits: pairs.map(({ old_string, new_string }) => ({ old_string, new_string })) };
    } else if (
      use.name === 'Write' &&
      writeAction(result.content) === 'new' &&
      typeof content === 'string'
    ) {
      input = { content };
    } else {
      return null;
    }
  }
  return {
    kind: 'tool',
    group: {
      use: { ...use, input },
      result: {
        type: 'tool_result',
        toolUseId: result.toolUseId,
        content: '',
        isError: false,
        patch: result.patch,
      },
    },
  };
}

function indexTranscript(raw: string, root: string): SessionIndex['files'] {
  const messages = parseChatSessionText(raw);
  const toolResults = indexToolResults(messages);
  const files = new Map<string, FileHistoryTurn[]>();
  for (const msg of messages) {
    if (!msg.uuid) continue;
    const groups = groupToolCalls(msg, toolResults).filter(g => g.result && !g.result.isError);
    const local = touchedFiles(groups).flatMap(file => {
      const rel = projectRelative(file.path, root);
      return rel ? [{ ...file, path: rel }] : [];
    });
    for (const file of mergeTouchedFiles(local)) {
      const rel = file.path;
      const writes = file.sources.filter(source => source.group.use.name !== 'Read');
      const sources = writes.flatMap(source => {
        const diff = recordedDiff(source);
        return diff ? [diff] : [];
      });
      const turn = {
        messageUuid: msg.uuid,
        timestamp: msg.timestamp,
        file: { ...file, sources },
        missingDiff: sources.length < writes.length,
      };
      const matching = files.get(rel);
      if (matching) matching.push(turn);
      else files.set(rel, [turn]);
    }
  }
  return files;
}

async function refreshProject(index: ProjectIndex, projectDir: string, root: string) {
  const paths = await listProjectSessionFiles(projectDir);
  const present = new Set(paths);
  for (const path of index.files.keys()) {
    if (!present.has(path)) index.files.delete(path);
  }

  let unreadable = 0;
  for (const path of paths) {
    try {
      const stat = await fs.stat(path);
      if (!stat.isFile()) continue;
      const stamp = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
      if (index.files.get(path)?.stamp !== stamp) {
        const files = indexTranscript(await readTextFile(path), root);
        index.files.set(path, { stamp, files });
      }
    } catch {
      index.files.delete(path);
      unreadable++;
    }
  }
  return unreadable;
}

/** Keep only activity and recorded diffs, indexed by path within each session.
 * The watcher re-runs active queries. Refreshes probe transcript stamps and
 * parse changed sessions only, and simultaneous readers share the scan. */
export async function readProjectFileHistory(
  projectDir: string,
  root: string,
  path: string
): Promise<FileHistory> {
  const rel = projectRelative(path, root);
  if (!rel) throw new Error('File is outside the project');
  const key = `${projectDir}\0${root}`;
  const current = projects.get(key) ?? { files: new Map<string, SessionIndex>() };
  projects.delete(key);
  projects.set(key, current);
  if (projects.size > PROJECT_CACHE_LIMIT) {
    const oldest = projects.keys().next().value;
    if (oldest !== undefined) projects.delete(oldest);
  }

  current.refreshing ??= Promise.all([
    refreshProject(current, projectDir, root),
    getSessionList(projectDir),
  ])
    .then(([unreadable, summaries]) => ({ unreadable, summaries }))
    .finally(() => {
      current.refreshing = undefined;
    });
  const { unreadable, summaries } = await current.refreshing;
  const sessions = new Map(summaries.map(session => [session.filename, session]));
  const matches: FileHistorySession[] = [];
  for (const [filePath, entry] of current.files) {
    const turns = entry.files.get(rel);
    const session = sessions.get(basename(filePath));
    if (turns?.length && session)
      matches.push({ session, turns, otherFiles: entry.files.size - 1 });
  }
  return { sessions: matches, unreadable };
}
