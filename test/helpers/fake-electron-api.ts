// A fake `window.electronAPI` for renderer tests.
//
// The renderer talks to the main process through exactly one object, injected by
// the preload bridge (`electron/preload.ts`). That single seam is what makes the
// renderer testable without Electron: install a stand-in here and every hook and
// component that reaches for `window.electronAPI` runs unmodified, in jsdom, with
// no `~/.claude` on disk and no IPC.
//
// Two kinds of members, mirroring the real bridge:
//   - request/response methods → `vi.fn()` returning the `{ data, error }`
//     envelope every handler answers with, so a test can assert what the renderer
//     asked for and script what it gets back;
//   - event channels (`on*`) → a `Channel`, which hands back an unsubscribe
//     disposer exactly like the preload `subscribe()` helper. A test drives the
//     renderer by calling `channels.<name>.emit(payload)`.
//
// `Channel.listenerCount` is deliberately exposed: a subscription that outlives
// the component that made it is a real leak class here (the chat channels are
// subscribed mount-only), and it is only observable from this side.
//
// The surface is intentionally partial — it covers what the tests under `test/`
// actually exercise, not all 83 channels. Widen it as tests reach further; the
// cast in `installFakeElectronAPI` is the one place that concession is made.

import { vi } from 'vitest';
import type { FileHistory } from '../../electron/modules/file-history';
import type { AiModelPrice, InsightResult } from '../../electron/shared/ai-settings';
import type {
  PromptTemplate,
  PromptTemplateInput,
  PromptCandidates,
} from '../../electron/shared/playbook-types';
import type { RemoteHost, RemoteHostInput } from '../../electron/shared/remote-host';
import type { RemoteLensState } from '../../electron/shared/remote-session';
import type { StatusSummary } from '../../electron/shared/status-surface';
import type {
  ChatChunkEvent,
  ChatContextUsageEvent,
  ChatDoneEvent,
  ChatErrorEvent,
  ChatMessage,
  ChatMessageEvent,
  ChatToolActivityEvent,
  PermissionRequest,
  SideQuestionAnswer,
  SideQuestionTurn,
} from '../../electron/shared/chat-types';
import type {
  ActiveSession,
  BgSession,
  DeleteRequest,
  DeleteSessionResult,
  ClaudeMdHierarchy,
  EffectiveConfig,
  InstalledPlugin,
  LiveEvent,
  LiveWatchStatus,
  McpData,
  MemoryData,
  SessionActivity,
  SessionArtifacts,
  SessionSummary,
  TaskGroup,
  ConversationSearchRequest,
  ConversationSearchResult,
  ExchangeOutcome,
  ExchangeRequest,
  PurgePlan,
  PurgeResult,
  VaultLinkAnswer,
  LocalImageAnswer,
  ProjectDirListing,
  ProjectFileAnswer,
} from '../../src/types';
import type { DerivedDescription, DuplicateGroup, UpdateInfo } from '../../src/hooks/useIPC';

/** The envelope every IPC handler returns (`electron/ipc/kit.ts`). */
type IpcResult<T> = { data: T | null; error: string | null };

export const ok = <T>(data: T): IpcResult<T> => ({ data, error: null });
export const fail = <T = never>(error: string): IpcResult<T> => ({ data: null, error });

/** A purge plan with nothing in it — the default answer, overridden per test. */
export const emptyPurgePlan = (over: Partial<PurgePlan> = {}): PurgePlan => ({
  projectPath: null,
  items: [],
  projects: [],
  notes: [],
  totalItems: null,
  raw: '',
  ...over,
});

/**
 * A purge outcome. Defaults to the clean one — the only status the dialog may
 * read as "this is over" — so a test that cares about a partial or refused run
 * has to say which.
 */
export const purgeResult = (over: Partial<PurgeResult> = {}): PurgeResult => ({
  status: 'clean',
  output: '',
  projects: [],
  paths: [],
  refusal: null,
  error: null,
  ...over,
});

/** One `on*` channel: subscribe returns a disposer, like the preload bridge. */
export class Channel<T> {
  private listeners = new Set<(payload: T) => void>();

  /** Matches the preload signature: `(cb) => unsubscribe`. */
  readonly subscribe = (cb: (payload: T) => void): (() => void) => {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  };

  /** Deliver an event to every current subscriber. */
  emit(payload: T): void {
    // Copy first: a listener may unsubscribe while we iterate.
    for (const cb of [...this.listeners]) cb(payload);
  }

  /** Live subscriptions — asserts that cleanup actually ran. */
  get listenerCount(): number {
    return this.listeners.size;
  }
}

export function createChannels() {
  return {
    chatStarted: new Channel<string>(),
    chatChunk: new Channel<ChatChunkEvent>(),
    chatToolActivity: new Channel<ChatToolActivityEvent>(),
    chatMessage: new Channel<ChatMessageEvent>(),
    chatContextUsage: new Channel<ChatContextUsageEvent>(),
    chatDone: new Channel<ChatDoneEvent>(),
    chatError: new Channel<ChatErrorEvent>(),
    permissionRequest: new Channel<PermissionRequest>(),
    /** `data:changed` — the watcher event, payload = affected scopes (or null). */
    dataChanged: new Channel<unknown>(),
    /** `live:activeSessions` — the session registry, pushed on status transitions. */
    activeSessions: new Channel<ActiveSession[]>(),
    /** `live:sessionActivity` — the Monitor's tail digests, pushed per append burst. */
    sessionActivity: new Channel<SessionActivity[]>(),
    /** `live:bgSessions` — background agents (jobs + daemon roster). */
    bgSessions: new Channel<BgSession[]>(),
    /** `live:event` — the Live Monitor's transcript tail, one event per record. */
    liveEvent: new Channel<LiveEvent>(),
    /**
     * `live:watchStatus` — how the main's tail is attached. It exists because a
     * watch can start out `pending` (the requested session has no transcript
     * yet) and nothing else would ever tell the renderer it went live (#194).
     */
    liveWatchStatus: new Channel<LiveWatchStatus>(),
    // What a remote pane's Lens knows about its session (#294), pushed by main.
    lensState: new Channel<RemoteLensState>(),
    /** `notifications:restoreSession` — a menu bar row picked, by instance id. */
    restoreSession: new Channel<string>(),
  };
}

export type FakeChannels = ReturnType<typeof createChannels>;

export function createFakeElectronAPI(channels: FakeChannels) {
  const sessions = {
    getChat: vi.fn(async (_hash: string, _filename: string) => ok<ChatMessage[]>([])),
    startMessage: vi.fn(
      async (
        _realPath: string,
        _message: string,
        _model?: string,
        _permissionMode?: string,
        _messageUuid?: string
      ) => ok(null)
    ),
    sendMessage: vi.fn(
      async (
        _realPath: string,
        _sessionId: string,
        _message: string,
        _model?: string,
        _permissionMode?: string,
        _messageUuid?: string
      ) => ok(null)
    ),
    stopMessage: vi.fn(async () => ok(null)),
    endChat: vi.fn(async () => ok(null)),
    // A side question (`/btw`) on the live chat. No answer is the honest
    // default — the CLI's own "nothing came back" — so a test wanting a reply
    // scripts one.
    sideQuestion: vi.fn(
      async (_sessionId: string, _question: string, _history: SideQuestionTurn[], _id: string) =>
        ok<SideQuestionAnswer>({ response: null, synthetic: true })
    ),
    cancelSideQuestion: vi.fn(async (_requestId: string) => ok(null)),
    // Session deletion: `getArtifacts` is the inventory the dialog shows,
    // `deleteSession` the act. The default answer is a clean success — the
    // interesting cases are the partial ones, scripted per test.
    getArtifacts: vi.fn(async (_hash: string, _filename: string) =>
      ok<SessionArtifacts>({ sessionId: 'sess1', artifacts: [] })
    ),
    deleteSession: vi.fn(async (_requests: DeleteRequest[]) =>
      ok<DeleteSessionResult>({ outcomes: [], deleted: [], warnings: [], succeeded: true })
    ),
    respondPermission: vi.fn(async (_requestId: string, _decision: unknown) => ok(null)),
    // The sessions list. A search result carries no cost/token figures, so the
    // results view resolves the real `SessionSummary` through this before it can
    // open a hit — and refuses the hit when the session is no longer listed.
    listByProject: vi.fn(async (_hash: string) => ok<SessionSummary[]>([])),

    onChatStarted: channels.chatStarted.subscribe,
    onChatChunk: channels.chatChunk.subscribe,
    onChatToolActivity: channels.chatToolActivity.subscribe,
    onChatMessage: channels.chatMessage.subscribe,
    onChatContextUsage: channels.chatContextUsage.subscribe,
    onChatDone: channels.chatDone.subscribe,
    onChatError: channels.chatError.subscribe,
    onPermissionRequest: channels.permissionRequest.subscribe,
  };

  const telemetry = {
    track: vi.fn(async (_name: string, _props?: Record<string, string | number>) => ok(null)),
    trackError: vi.fn(
      async (
        _error: { name?: string; message: string; stack?: string },
        _kind?: 'crash' | 'unhandled' | 'handled',
        _severity?: 'fatal' | 'error'
      ) => ok(null)
    ),
    // The opt-out switch in Settings → Privacy: on until the user turns it off.
    isEnabled: vi.fn(async () => ok(true)),
    setEnabled: vi.fn(async (_enabled: boolean) => ok(null)),
  };

  // `claudeCodeVersion` is `claude --version` asked to the CLI on PATH — NOT the
  // SDK handshake's `claude_code_version`, which reports the CLI bundled with the
  // shipped Agent SDK. Settings and the launch notice both read this one.
  const updates = {
    claudeCodeVersion: vi.fn(async () => ok<{ version: string | null }>({ version: null })),
    // The GitHub releases check. `null` is "nothing learned": Settings draws a
    // dash for the latest release, and no test here depends on the network.
    check: vi.fn(async () => ok<UpdateInfo | null>(null)),
  };

  // `claude mcp list`, the source behind Settings → MCP servers. Empty, with a
  // probe that never ran: a test that needs servers pushes its own.
  const mcp = {
    getGlobal: vi.fn(async () =>
      ok<McpData>({
        cloudServers: [],
        localServers: [],
        unlistedServers: [],
        totalProjects: 0,
        probe: { command: 'claude mcp list', observedAt: null, error: null },
      })
    ),
  };

  // The CLAUDE.md cascade of a project. No layers by default.
  const claudeMd = {
    getHierarchy: vi.fn(async (_realPath: string) => ok<ClaudeMdHierarchy>({ layers: [] })),
  };

  // Project deletion is delegated to `claude project purge`: `planPurge` is the
  // `--dry-run` plan the confirmation dialog shows, `purge` the execution.
  // `getDescription` is the read-only derivation from the project's CLAUDE.md —
  // there is no writer counterpart on purpose: an edited description is stored
  // in the prefs, never back into that file. `detectDuplicates` is read-only
  // too, and has no merge beside it any more: the Duplicates view only reports.
  const projects = {
    getDescription: vi.fn(async (_realPath: string) => ok<DerivedDescription | null>(null)),
    detectDuplicates: vi.fn(async () => ok<DuplicateGroup[]>([])),
    planPurge: vi.fn(async (_hash: string) => ok(emptyPurgePlan())),
    purge: vi.fn(async (_hash: string) => ok(purgeResult())),
  };

  // The effective config, resolved through the Agent SDK. `null` data is a real
  // answer, not a test shortcut — the SDK may not be reachable — and every view
  // that reads it renders around that case.
  const config = {
    getEffective: vi.fn(async (_cwd?: string) => ok<EffectiveConfig | null>(null)),
  };

  // The plugins Claude Code can load: installed from a marketplace, or synced
  // by claude.ai to the logged-in account.
  const plugins = {
    getAll: vi.fn(async () => ok<InstalledPlugin[]>([])),
  };

  const prefs = {
    getAll: vi.fn(async () => ok<Record<string, unknown>>({})),
    set: vi.fn(async (_key: string, _value: unknown) => ok(null)),
  };

  // The Monitor joins two of these by sessionId: the registry says busy/waiting,
  // `getActivity` says at what. They are separate channels in the real bridge for
  // the same reason they are separate here — neither is derived from the other.
  const live = {
    getActiveSessions: vi.fn(async () => ok<ActiveSession[]>([])),
    onActiveSessionsChanged: channels.activeSessions.subscribe,
    getActivity: vi.fn(async () => ok<SessionActivity[]>([])),
    onSessionActivityChanged: channels.sessionActivity.subscribe,
    getSessions: vi.fn(async () => ok<BgSession[]>([])),
    onBgSessionsChanged: channels.bgSessions.subscribe,
    // The Live Monitor's tail. `startWatch` answers with the attachment state,
    // and `tailing` is the only one that means "you are seeing this session".
    startWatch: vi.fn(async (_hash: string, sessionId?: string) =>
      ok<LiveWatchStatus & { started: boolean }>({
        started: true,
        state: 'tailing',
        sessionId: sessionId ?? null,
        filePath: null,
      })
    ),
    stopWatch: vi.fn(async () => ok(null)),
    onEvent: channels.liveEvent.subscribe,
    onWatchStatus: channels.liveWatchStatus.subscribe,
  };

  const memory = {
    listProjects: vi.fn(async () => ok<Array<{ hash: string; realPath: string }>>([])),
    getProject: vi.fn(async (_hash: string) =>
      ok<MemoryData>({
        index: [],
        topics: {},
        memoryMd: null,
        projectLevelIndex: [],
        projectLevelTopics: {},
        projectLevelMemoryMd: null,
      })
    ),
  };

  // `~/.claude/tasks`, grouped per session. No tasks until a test scripts them.
  const tasks = {
    getByProject: vi.fn(async (_hash: string) => ok<TaskGroup[]>([])),
  };

  // Full-text search over the transcripts. Empty is the honest default: the
  // interesting cases (a hit, a truncated scan) are scripted per test.
  const search = {
    conversations: vi.fn(async (_request: ConversationSearchRequest) =>
      ok<ConversationSearchResult>({
        results: [],
        scanned: 0,
        parsed: 0,
        truncated: false,
        prefiltered: true,
        elapsedMs: 0,
      })
    ),
  };

  // The exchange a message between sessions belongs to (#280). `null` is the
  // honest default — "not in that transcript" — and a test that wants a thread
  // scripts one.
  const exchange = {
    get: vi.fn(async (_request: ExchangeRequest) => ok<ExchangeOutcome | null>(null)),
  };

  // The `[[wikilinks]]` a message cites, resolved against the project's files.
  // "Nothing resolves" is the honest default — a test that wants a chip to be
  // found scripts the answer, so the two verdicts are never confused by accident.
  const vault = {
    resolveLinks: vi.fn(async (_root: string, targets: string[]) =>
      ok<VaultLinkAnswer[]>(targets.map(target => ({ target, rel: null, match: null })))
    ),
    openFile: vi.fn(async (_root: string, _rel: string) => ok<null>(null)),
  };

  // The project file explorer. An empty tree and a missing file are the honest
  // defaults: a test that wants a listing or a file scripts it.
  const files = {
    history: vi.fn(async (_hash: string, _rel: string) =>
      ok<FileHistory>({ sessions: [], unreadable: 0 })
    ),
    listDir: vi.fn(async (_root: string, _rel: string) =>
      ok<ProjectDirListing>({ entries: [], truncated: false })
    ),
    readText: vi.fn(async (_root: string, _rel: string) =>
      ok<ProjectFileAnswer>({ status: 'missing' })
    ),
  };

  // An image linked by path. "Gone" is the honest default: a test that wants
  // the picture drawn scripts the `ok` answer with its data URI.
  const images = {
    read: vi.fn(async (_filePath: string, _root?: string) =>
      ok<LocalImageAnswer>({ status: 'missing' })
    ),
  };

  return {
    images,
    files,
    // No session has notes until a test says so.
    notes: {
      get: vi.fn(async (_sessionId: string) => ok('')),
      save: vi.fn(async (_sessionId: string, _text: string) => ok(null)),
    },
    // No Notes AI run answers anything until a test says so.
    ai: {
      insight: vi.fn(async (_sessionId: string, _kind: string) =>
        ok<InsightResult>({
          lines: [],
          truncated: false,
          model: 'claude-haiku-5-5',
          inputTokens: 0,
          outputTokens: 0,
          costUsd: 0,
        })
      ),
      cancelInsight: vi.fn(async (_sessionId: string) => ok(null)),
      catalog: vi.fn(async () => ok<AiModelPrice[]>([])),
    },
    playbook: {
      getTemplates: vi.fn(async (_hash: string) => ok<PromptTemplate[]>([])),
      getCandidates: vi.fn(async (_hash: string) =>
        ok<PromptCandidates>({ candidates: [], scannedSessions: 0, truncated: false })
      ),
      create: vi.fn(async (_hash: string, input: PromptTemplateInput) =>
        ok<PromptTemplate>({ ...input, id: 'template-1', createdAt: '', updatedAt: '' })
      ),
      promote: vi.fn(async (_hash: string, input: PromptTemplateInput) =>
        ok<PromptTemplate>({ ...input, id: 'template-1', createdAt: '', updatedAt: '' })
      ),
      update: vi.fn(async (_hash: string, id: string, input: PromptTemplateInput) =>
        ok<PromptTemplate>({ ...input, id, createdAt: '', updatedAt: '' })
      ),
      delete: vi.fn(async (_hash: string, _id: string) => ok(null)),
      dismiss: vi.fn(async (_hash: string, _text: string) => ok(null)),
    },
    // Saved ssh destinations for the remote terminal (#242). None is the honest
    // default; a test that connects scripts its host.
    remote: {
      listHosts: vi.fn(async () => ok<RemoteHost[]>([])),
      saveHost: vi.fn(async (input: RemoteHostInput) =>
        ok<RemoteHost>({ ...input, id: input.id ?? 'host-1' })
      ),
      deleteHost: vi.fn(async (_id: string) => ok(null)),
      // The remote Lens (#294): no reading until a test pushes one.
      getLensState: vi.fn(async (_terminalId: string) => ok<RemoteLensState | null>(null)),
      answerLens: vi.fn(async (_terminalId: string, _text: string) => ok(null)),
      retryLens: vi.fn(async (_terminalId: string) => ok(null)),
      onLensState: channels.lensState.subscribe,
    },
    // The menu bar and the Dock: what the renderer last said about its tabs is
    // in `setStatus`'s calls, and a menu bar row is a `restoreSession` emit.
    notifications: {
      onEvent: vi.fn((_cb: (event: unknown) => void) => () => {}),
      clearBadge: vi.fn(async () => ok(true)),
      setStatus: vi.fn(async (_summary: StatusSummary | null) => ok(true)),
      onRestoreSession: channels.restoreSession.subscribe,
    },
    clipboard: {
      readText: vi.fn(async () => ok('')),
      writeText: vi.fn(async (_text: string) => ok(null)),
    },
    sessions,
    search,
    exchange,
    vault,
    telemetry,
    updates,
    mcp,
    claudeMd,
    projects,
    config,
    plugins,
    prefs,
    live,
    memory,
    tasks,
    onDataChanged: channels.dataChanged.subscribe,
  };
}

export type FakeElectronAPI = ReturnType<typeof createFakeElectronAPI>;

export interface FakeBridge {
  api: FakeElectronAPI;
  channels: FakeChannels;
  /** Remove the stand-in — call from `afterEach` so tests can't leak into each other. */
  restore: () => void;
}

/**
 * Install a fresh fake bridge on `window.electronAPI` and return the handles a
 * test drives it with. Call once per test; `restore()` in `afterEach`.
 */
export function installFakeElectronAPI(): FakeBridge {
  const channels = createChannels();
  const api = createFakeElectronAPI(channels);

  // The real `window.electronAPI` is the full 83-channel bridge; this fake covers
  // the slice under test, so the assignment is cast. Keeping the cast here — at
  // the single install point — is what lets the tests themselves stay typed.
  const w = window as unknown as { electronAPI?: unknown };
  const previous = w.electronAPI;
  w.electronAPI = api;

  return {
    api,
    channels,
    restore: () => {
      w.electronAPI = previous;
    },
  };
}

// ─── Fixtures ────────────────────────────────────────────────────────────────

let uuidCounter = 0;

/** A minimal assistant message, as the stream emits it. */
export function assistantMessage(text: string, uuid?: string): ChatMessage {
  return {
    uuid: uuid ?? `assistant-${++uuidCounter}`,
    role: 'assistant',
    timestamp: new Date(0).toISOString(),
    model: 'claude-sonnet-5',
    content: [{ type: 'text', text }],
  };
}

/** A user message carrying a tool result — what the SDK emits when a tool ends. */
export function toolResultMessage(toolUseId: string, content: string, uuid?: string): ChatMessage {
  return {
    uuid: uuid ?? `tool-result-${++uuidCounter}`,
    role: 'user',
    timestamp: new Date(0).toISOString(),
    content: [{ type: 'tool_result', toolUseId, content, isError: false }],
  };
}

/**
 * A session row as `sessions:listByProject` builds it. Every figure defaults to
 * zero on purpose: a test that asserts on cost or tokens has to set them, so the
 * fixture can never be mistaken for a real reading.
 */
export function sessionSummary(over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    filename: 'aaaaaaaa-1111-2222-3333-444444444444.jsonl',
    date: new Date(0).toISOString(),
    inputTokens: 0,
    outputTokens: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    totalTokens: 0,
    estimatedCost: 0,
    cacheSavings: 0,
    messageCount: 0,
    models: {},
    ...over,
  };
}

/** A tool-approval request as `canUseTool` forwards it. */
export function permissionRequest(
  requestId: string,
  sessionId: string,
  overrides: Partial<PermissionRequest> = {}
): PermissionRequest {
  return {
    requestId,
    sessionId,
    toolName: 'Bash',
    input: { command: 'ls' },
    toolUseID: `tool-use-${requestId}`,
    ...overrides,
  };
}
