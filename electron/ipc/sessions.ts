// IPC: reading sessions (sessions, search, exchange, vault, files, images, export).

import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { basename, join } from 'path';
import os from 'os';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';

import { getSessionList } from '../modules/cost-tracker';
import { readProjectFileHistory } from '../modules/file-history';
import { readChatSessionViaSdk, readSubagentTranscriptViaSdk } from '../modules/session-reader';
import { readSessionSubagentsViaSdk } from '../modules/subagents-reader';
import { searchSessions, type SearchRequest } from '../modules/session-search';
import { readExchange } from '../modules/session-exchange';
import type { ExchangeRequest } from '../shared/exchange-types';
import { resolveVaultFile, resolveVaultLinks } from '../modules/vault-index';
import { readLocalImage } from '../modules/local-image';
import { createProjectRootGuard, listProjectDir, readProjectFile } from '../modules/project-files';
import { getSessionArtifacts, deleteSessionArtifacts } from '../modules/session-deleter';
import { discoverKnownProjectPaths } from '../modules/studio-reader';
import { CLAUDE_DIR } from '../utils';
import { getMainWindow } from '../app-window';
import {
  PROJECTS_DIR,
  TASKS_DIR,
  assertValidFilename,
  assertValidHash,
  err,
  handleIpc,
  ok,
  projectDir,
  resolveProjectPathForPlan,
  sessionSource,
} from './kit';

type ExportSaveResult = { canceled: boolean; filePath: string | null };

function cleanDefaultFilename(filename: string, extension: string): string {
  const fallback = `claudelens-export${extension}`;
  const base = basename(filename || fallback)
    // eslint-disable-next-line no-control-regex -- intentionally strip control chars from filenames
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
  const normalized = base || fallback;
  return normalized.toLowerCase().endsWith(extension) ? normalized : `${normalized}${extension}`;
}

async function chooseExportPath(
  defaultFilename: string,
  extension: string,
  filters: Electron.FileFilter[]
): Promise<ExportSaveResult> {
  const options: Electron.SaveDialogOptions = {
    defaultPath: cleanDefaultFilename(defaultFilename, extension),
    filters,
  };
  const win = getMainWindow();
  const result = win
    ? await dialog.showSaveDialog(win, options)
    : await dialog.showSaveDialog(options);

  if (result.canceled || !result.filePath) return { canceled: true, filePath: null };

  const filePath = result.filePath.toLowerCase().endsWith(extension)
    ? result.filePath
    : `${result.filePath}${extension}`;
  return { canceled: false, filePath };
}

// ── vault:* — the `[[wikilinks]]` Claude writes into a conversation ──────────
//
// Resolution stays in the main process because the answer is small and the
// question would be huge: the renderer asks about the handful of names one
// message cites, never for a listing of the project (the why is in
// `modules/vault-index.ts`). `root` is the project's real cwd, which the chat
// view already holds; every path that reaches the filesystem is rebuilt from
// the index under that root, never taken from the renderer's string.
const MAX_VAULT_TARGETS = 64;

// The project file explorer: one directory level, and one file as text. The
// root must be a project the registry knows and `rel` must stay under it (see
// `project-files.ts`), and neither writes. An image is read through `images:read`, opening a file in its
// own app through `vault:openFile` — the explorer adds no third read path.
const assertProjectRoot = createProjectRootGuard(discoverKnownProjectPaths);

export function registerSessionsIpc(): void {
  handleIpc('export:markdown', async (defaultFilename: string, content: string) => {
    if (typeof content !== 'string') throw new Error('Missing markdown content');
    const chosen = await chooseExportPath(defaultFilename, '.md', [
      { name: 'Markdown', extensions: ['md'] },
    ]);
    if (chosen.canceled || !chosen.filePath) return chosen;
    writeFileSync(chosen.filePath, content, 'utf-8');
    return chosen;
  });

  ipcMain.handle('export:pdf', async (_event, defaultFilename: string, html: string) => {
    let printWindow: BrowserWindow | null = null;
    let tempDir: string | null = null;

    try {
      if (typeof html !== 'string' || !html.trim()) throw new Error('Missing HTML content');
      const chosen = await chooseExportPath(defaultFilename, '.pdf', [
        { name: 'PDF', extensions: ['pdf'] },
      ]);
      if (chosen.canceled || !chosen.filePath) return ok(chosen);

      tempDir = mkdtempSync(join(os.tmpdir(), 'claudelens-export-'));
      const htmlPath = join(tempDir, 'export.html');
      writeFileSync(htmlPath, html, 'utf-8');

      printWindow = new BrowserWindow({
        show: false,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      await printWindow.loadFile(htmlPath);
      // The export document loads the app's reading fonts (Inter / JetBrains
      // Mono) from the network; print only once they've resolved (or failed —
      // fonts.ready settles either way, and the stacks have system fallbacks).
      await printWindow.webContents.executeJavaScript(
        'document.fonts.ready.then(() => true)',
        true
      );
      const pdf = await printWindow.webContents.printToPDF({
        printBackground: true,
        pageSize: 'A4',
      });

      writeFileSync(chosen.filePath, pdf);
      return ok(chosen);
    } catch (e) {
      return err(e);
    } finally {
      if (printWindow && !printWindow.isDestroyed()) printWindow.close();
      if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    }
  });

  handleIpc('sessions:listByProject', async (hash: string) => {
    const projectPath = projectDir(hash);
    const sessions = await getSessionList(projectPath);
    return sessions;
  });

  handleIpc('files:history', async (hash: string, rel: string) => {
    const { projectDir, cwd } = sessionSource(hash);
    if (!projectDir || !cwd || typeof rel !== 'string') throw new Error('Missing project or file');
    return readProjectFileHistory(projectDir, cwd, rel);
  });

  handleIpc('sessions:getChat', async (hash: string, filename: string) => {
    assertValidFilename(filename);
    // POC: lo storico è letto ESCLUSIVAMENTE via Agent SDK (getSessionMessages).
    // NB: tronca alla compaction (perde la storia pre-`/compact`).
    const sessionId = filename.replace(/\.jsonl$/, '');
    const messages = await readChatSessionViaSdk(sessionId, sessionSource(hash));
    return messages;
  });

  handleIpc('sessions:getSubagents', async (hash: string, filename: string) => {
    assertValidFilename(filename);
    // POC: metadati sub-agenti via SDK (listSubagents + getSubagentMessages).
    const sessionId = filename.replace(/\.jsonl$/, '');
    const metas = await readSessionSubagentsViaSdk(sessionId, sessionSource(hash));
    return metas;
  });

  handleIpc(
    'sessions:getSubagentTranscript',
    async (hash: string, filename: string, agentId: string) => {
      assertValidFilename(filename);
      // POC: transcript sub-agente via SDK (getSubagentMessages).
      const sessionId = filename.replace(/\.jsonl$/, '');
      const messages = await readSubagentTranscriptViaSdk(sessionId, agentId, sessionSource(hash));
      return messages;
    }
  );

  handleIpc('sessions:getArtifacts', async (hash: string, filename: string) => {
    assertValidFilename(filename);
    const projectPath = projectDir(hash);
    const artifacts = await getSessionArtifacts(projectPath, TASKS_DIR, filename);
    return artifacts;
  });

  // Full-text search across the transcripts on disk (`modules/session-search.ts`).
  // The renderer supplies the query; everything that becomes a path is derived
  // here — `projectHash` is validated the same way every other project-scoped
  // handler validates it, and the roots are this process' own constants, so no
  // caller-supplied path reaches the filesystem.
  //
  // `resolveProjectPathForPlan` is reused deliberately: it is the resolver that
  // answers "the project's real cwd, or nothing" rather than handing back the
  // lossy inversion of the folder name. A search result names the project it
  // found; naming it with a guess is the mistake #224 was made of.
  handleIpc('search:conversations', async (request: unknown) => {
    const req = (request && typeof request === 'object' ? request : {}) as SearchRequest;
    if (req.projectHash !== undefined) assertValidHash(req.projectHash);
    const outcome = await searchSessions(
      PROJECTS_DIR,
      req,
      hash => resolveProjectPathForPlan(hash) ?? undefined
    );
    return outcome;
  });

  // ── exchange:* — the conversation a message between sessions belongs to ─────
  //
  // Joins the two halves of a `SendMessage` on `msg_id` across every transcript
  // on disk (`modules/session-exchange.ts`, #280). Cross-project by construction,
  // and answered in the main process for the reason search is: the transcripts
  // stay here, and only the resolved exchange crosses IPC. The request names a
  // session and a message id and reaches no filesystem path of its own.
  handleIpc('exchange:get', async (request: unknown) => {
    const req = (request && typeof request === 'object' ? request : {}) as Partial<ExchangeRequest>;
    if (typeof req.sessionId !== 'string' || !req.sessionId) throw new Error('sessionId required');
    if (typeof req.msgId !== 'string' || !req.msgId) throw new Error('msgId required');
    const outcome = await readExchange(
      PROJECTS_DIR,
      { sessionId: req.sessionId, msgId: req.msgId },
      hash => resolveProjectPathForPlan(hash) ?? undefined
    );
    return outcome;
  });

  handleIpc('vault:resolveLinks', async (root: unknown, targets: unknown) => {
    if (typeof root !== 'string' || !root) throw new Error('Missing project root');
    if (!Array.isArray(targets)) throw new Error('targets must be an array');
    const names = targets
      .filter((t): t is string => typeof t === 'string')
      .slice(0, MAX_VAULT_TARGETS);
    return resolveVaultLinks(root, names);
  });

  // Opening is deliberately the OS' job: the citations are PDFs as often as they
  // are notes, and the app that already knows how to show one is the one the user
  // picked. The `rel` came from `vault:resolveLinks`, and is re-resolved and
  // re-contained anyway — a handler that trusts its own earlier answer is a
  // handler that trusts the renderer.
  handleIpc('vault:openFile', async (root: unknown, rel: unknown) => {
    if (typeof root !== 'string') throw new Error('Missing project root');
    if (typeof rel !== 'string') throw new Error('Missing file path');
    const failure = await shell.openPath(resolveVaultFile(root, rel));
    if (failure) throw new Error(failure);
    return null;
  });

  handleIpc('files:listDir', async (root: unknown, rel: unknown) => {
    if (typeof root !== 'string' || !root) throw new Error('Missing project root');
    if (typeof rel !== 'string') throw new Error('Missing directory path');
    assertProjectRoot(root);
    return await listProjectDir(root, rel);
  });

  handleIpc('files:readText', async (root: unknown, rel: unknown) => {
    if (typeof root !== 'string' || !root) throw new Error('Missing project root');
    if (typeof rel !== 'string') throw new Error('Missing file path');
    assertProjectRoot(root);
    return await readProjectFile(root, rel);
  });

  // An image a message links by path, as a `data:` URI the CSP lets the renderer
  // draw. Contained to the home, the temp dirs (Claude Code's scratchpad lives
  // in `/private/tmp/claude-<uid>/…`) and the project root the chat is open on;
  // the bytes are sniffed, so only a raster image ever comes back — see the
  // module for why each fence is there.
  handleIpc('images:read', async (filePath: unknown, root: unknown) => {
    if (typeof filePath !== 'string' || !filePath) throw new Error('Missing file path');
    const bases = [os.homedir(), os.tmpdir(), '/tmp'];
    if (typeof root === 'string' && root) bases.push(root);
    return await readLocalImage(filePath, bases);
  });

  // The renderer sends what it showed: each selected path, and which of them the
  // dialog presented as `locked`. `required` is what makes the answer meaningful —
  // a delete that leaves the transcript behind is a failure, and without the flag
  // this handler had no way to say so.
  handleIpc('sessions:deleteSession', async (requests: unknown) => {
    if (!Array.isArray(requests)) throw new Error('requests must be an array');
    const parsed = requests.map(r => {
      const item = r as { path?: unknown; required?: unknown };
      if (typeof item?.path !== 'string') throw new Error('each request needs a string path');
      return { path: item.path, required: item.required === true };
    });
    return deleteSessionArtifacts(parsed, CLAUDE_DIR);
  });
}
