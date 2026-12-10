import type { BashEditFile, ChatContentBlock, ChatMessage } from './chat-types';

type ToolUse = Extract<ChatContentBlock, { type: 'tool_use' }>;
type ToolResult = Extract<ChatContentBlock, { type: 'tool_result' }>;

export type ToolGroup = {
  use: ToolUse;
  result: ToolResult | null;
  /** A topic selected from a tool call that may touch several files. */
  memoryChangePath?: string;
};

/** Parallel calls can return in a different order, on separate transcript rows. */
export function indexToolResults(messages: ChatMessage[]): Map<string, ToolResult> {
  const results = new Map<string, ToolResult>();
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type === 'tool_result' && !results.has(block.toolUseId)) {
        results.set(block.toolUseId, block);
      }
    }
  }
  return results;
}

export function groupToolCalls(
  message: ChatMessage,
  results: ReadonlyMap<string, ToolResult>
): ToolGroup[] {
  return message.content.flatMap(block =>
    block.type === 'tool_use' ? [{ use: block, result: results.get(block.id) ?? null }] : []
  );
}

/** Whether a `Write` created the file or overwrote an existing one — read from
 *  the tool result, the only place that says. `wrote` when it doesn't (no result
 *  yet on a live turn, or unrecognised wording): claiming either would lie. */
export function writeAction(result: string | null | undefined): 'new' | 'revised' | 'wrote' {
  if (!result) return 'wrote';
  if (/file created successfully/i.test(result)) return 'new';
  if (/has been updated/i.test(result)) return 'revised';
  return 'wrote';
}

// Estrae l'estensione per il chip lingua
export function fileExt(path: string): string {
  // Only the basename can carry an extension. `split('.').pop()` on a path with
  // no dot returns the whole string, so a file like `LICENSE` would surface its
  // entire path as a bogus "extension" (rendered in the file chip). Guard on a
  // real dot inside the basename; `dot > 0` also drops dotfiles (`.gitignore`).
  const name = path.split(/[/\\]/).pop() ?? path;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

// Tool che operano su un singolo file su disco: ne estraiamo il path per i chip
// file mostrati nell'header minimal ("tools hidden" → quali file ha toccato).
// `MultiEdit` is in here for the same reason it is in MissionRail's EDIT_TOOLS:
// it carries a `file_path` and mutates it, so a turn made only of MultiEdits
// used to show no file chips at all.
const FILE_PATH_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/** Path del file su cui ha agito un tool, se è un tool file-oriented; altrimenti null. */
export function toolFilePath(name: string, input: Record<string, unknown>): string | null {
  if (!FILE_PATH_TOOLS.has(name)) return null;
  const p = input.file_path ?? input.notebook_path;
  return typeof p === 'string' && p ? p : null;
}

/** What a turn did to a file, net of every call that touched it. */
export type FileAction = 'read' | 'edited' | 'created' | 'deleted';

/** One call that touched the file: a file tool with its input, or a shell run
 *  with the hunks Claude Code recorded for this file on its result row —
 *  `file` is null when the run changed the path but recorded no hunks for it
 *  (past the cap, or `unavailable`). */
export type FileChangeSource =
  | { kind: 'tool'; group: ToolGroup }
  | { kind: 'bash'; group: ToolGroup; file: BashEditFile | null };

export type TouchedFile = {
  path: string;
  ext: string;
  action: FileAction;
  /** Every call that touched the path, in transcript order. */
  sources: FileChangeSource[];
};

// A file read and then edited is an edited file; one created and then edited
// is still a new file; anything deleted at some point is gone. The rank is the
// net effect, not the first verb seen.
const FILE_ACTION_RANK: Record<FileAction, number> = { read: 0, edited: 1, created: 2, deleted: 3 };

function fileToolAction(g: ToolGroup): FileAction {
  if (g.use.name === 'Read') return 'read';
  if (g.use.name === 'Write' && g.result && writeAction(g.result.content) === 'new')
    return 'created';
  return 'edited';
}

/** Raccoglie i file toccati da un insieme di tool group, in ordine, deduplicati
 *  per path — i tool file (`Read`/`Write`/`Edit`/…) dal loro input, e i file
 *  che un comando shell ha riscritto dal `bashEditDiff` del suo risultato
 *  (#265): senza il secondo, un turno in cui Claude modifica con `sed` o un
 *  heredoc non mostra alcun file. */
export function touchedFiles(groups: ToolGroup[]): TouchedFile[] {
  const acc = new TouchedFilesAcc();
  for (const g of groups) {
    const p = toolFilePath(g.use.name, g.use.input as Record<string, unknown>);
    if (p) acc.add(p, fileToolAction(g), { kind: 'tool', group: g });
    const diff = g.result?.bashEditDiff;
    if (!diff) continue;
    const withHunks = new Set<string>();
    for (const file of diff.files) {
      withHunks.add(file.filePath);
      const action = file.deleted ? 'deleted' : file.created ? 'created' : 'edited';
      acc.add(file.filePath, action, { kind: 'bash', group: g, file });
    }
    for (const path of diff.changedFiles) {
      if (!withHunks.has(path)) acc.add(path, 'edited', { kind: 'bash', group: g, file: null });
    }
  }
  return acc.list();
}

/** The files of several lists as one, in order — a path in two of them is one
 *  file with every source, the way `touchedFiles` folds two calls on one path.
 *  Used where a turn's own files meet the run of tool-only turns folded into it. */
export function mergeTouchedFiles(...lists: TouchedFile[][]): TouchedFile[] {
  const acc = new TouchedFilesAcc();
  for (const list of lists) {
    for (const f of list) for (const s of f.sources) acc.add(f.path, f.action, s);
  }
  return acc.list();
}

class TouchedFilesAcc {
  private byPath = new Map<string, TouchedFile>();
  add(path: string, action: FileAction, source: FileChangeSource) {
    const cur = this.byPath.get(path);
    if (cur) {
      cur.sources.push(source);
      if (FILE_ACTION_RANK[action] > FILE_ACTION_RANK[cur.action]) cur.action = action;
    } else this.byPath.set(path, { path, ext: fileExt(path), action, sources: [source] });
  }
  list(): TouchedFile[] {
    return [...this.byPath.values()];
  }
}
