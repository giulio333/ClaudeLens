import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { PromptTemplateInput } from './shared/playbook-types';
import type { RemoteHostInput } from './shared/remote-host';
import type { RemoteLensState } from './shared/remote-session';
import type { SideQuestionTurn } from './shared/chat-types';

// Subscribe to a renderer IPC channel with a *named* handler and return an
// unsubscribe disposer. Unlike `removeAllListeners(channel)` (the old pattern),
// this removes only this subscription, so two components can listen on the same
// channel without silently clobbering each other's listener — and a re-render
// can't drop an event in the gap between a removeAll and the re-add. Callers must
// call the returned disposer on cleanup (mirrors `onDataChanged`).
function subscribe<T extends unknown[]>(channel: string, cb: (...args: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, ...args: unknown[]) => cb(...(args as T));
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

// Several Mission Controls can be mounted at once now that a terminal session
// can be parked (kept alive, hidden): each holds ~3 `live:activeSessions`
// subscriptions (Mission Control, its rail, the embedded Lens) plus its pane's
// `terminal:data`/`terminal:exit`. Node's default of 10 listeners per channel
// would print a MaxListenersExceededWarning from the third parked session on,
// for listeners that are all legitimate and all removed on unmount.
ipcRenderer.setMaxListeners(64);

contextBridge.exposeInMainWorld('electronAPI', {
  memory: {
    listProjects: () => ipcRenderer.invoke('memory:listProjects'),
    getProject: (hash: string) => ipcRenderer.invoke('memory:getProject', hash),
    createTopic: (hash: string, input: object) =>
      ipcRenderer.invoke('memory:createTopic', hash, input),
    updateTopic: (hash: string, filename: string, input: object) =>
      ipcRenderer.invoke('memory:updateTopic', hash, filename, input),
    deleteTopic: (hash: string, filename: string) =>
      ipcRenderer.invoke('memory:deleteTopic', hash, filename),
  },
  cost: {
    getSummary: () => ipcRenderer.invoke('cost:getSummary'),
    getByProject: (hash: string) => ipcRenderer.invoke('cost:getByProject', hash),
    getPricingMeta: () => ipcRenderer.invoke('cost:getPricingMeta'),
  },
  claudeMd: {
    getGlobal: () => ipcRenderer.invoke('claudeMd:getGlobal'),
    getHierarchy: (realPath: string) => ipcRenderer.invoke('claudeMd:getHierarchy', realPath),
    writeGlobal: (content: string) => ipcRenderer.invoke('claudeMd:writeGlobal', content),
    writeFile: (filePath: string, content: string) =>
      ipcRenderer.invoke('claudeMd:writeFile', filePath, content),
    deleteGlobal: () => ipcRenderer.invoke('claudeMd:deleteGlobal'),
    deleteFile: (filePath: string) => ipcRenderer.invoke('claudeMd:deleteFile', filePath),
  },
  markdownFile: {
    write: (filePath: string, content: string) =>
      ipcRenderer.invoke('markdownFile:write', filePath, content),
    delete: (filePath: string, opts?: { pruneEmptyDir?: boolean }) =>
      ipcRenderer.invoke('markdownFile:delete', filePath, opts),
  },
  exportFile: {
    saveMarkdown: (defaultFilename: string, content: string) =>
      ipcRenderer.invoke('export:markdown', defaultFilename, content),
    savePdf: (defaultFilename: string, html: string) =>
      ipcRenderer.invoke('export:pdf', defaultFilename, html),
  },
  search: {
    // Full-text search over the transcripts. One request object rather than
    // positional args: the caps and the flags are all optional and the main
    // process re-reads every field defensively anyway.
    conversations: (request: {
      text: string;
      projectHash?: string;
      includeThinking?: boolean;
      maxSessions?: number;
      maxHitsPerSession?: number;
    }) => ipcRenderer.invoke('search:conversations', request),
  },
  exchange: {
    // The conversation a message received from another session belongs to,
    // joined on `msg_id` across every transcript on disk (#280).
    get: (request: { sessionId: string; msgId: string }) =>
      ipcRenderer.invoke('exchange:get', request),
  },
  images: {
    read: (filePath: string, root?: string) => ipcRenderer.invoke('images:read', filePath, root),
  },
  vault: {
    // The `[[wikilinks]]` a message cites, resolved against the project's own
    // files. One call per message, carrying only the names that message names —
    // the index itself never crosses the bridge.
    resolveLinks: (root: string, targets: string[]) =>
      ipcRenderer.invoke('vault:resolveLinks', root, targets),
    openFile: (root: string, rel: string) => ipcRenderer.invoke('vault:openFile', root, rel),
  },
  files: {
    history: (hash: string, rel: string) => ipcRenderer.invoke('files:history', hash, rel),
    // The project file explorer: one directory level per call, one file as text.
    listDir: (root: string, rel: string) => ipcRenderer.invoke('files:listDir', root, rel),
    readText: (root: string, rel: string) => ipcRenderer.invoke('files:readText', root, rel),
  },
  playbook: {
    getTemplates: (hash: string) => ipcRenderer.invoke('playbook:getTemplates', hash),
    getCandidates: (hash: string) => ipcRenderer.invoke('playbook:getCandidates', hash),
    create: (hash: string, input: PromptTemplateInput) =>
      ipcRenderer.invoke('playbook:create', hash, input),
    promote: (hash: string, input: PromptTemplateInput) =>
      ipcRenderer.invoke('playbook:promote', hash, input),
    update: (hash: string, id: string, input: PromptTemplateInput) =>
      ipcRenderer.invoke('playbook:update', hash, id, input),
    delete: (hash: string, id: string) => ipcRenderer.invoke('playbook:delete', hash, id),
    dismiss: (hash: string, text: string) => ipcRenderer.invoke('playbook:dismiss', hash, text),
  },
  notes: {
    get: (sessionId: string) => ipcRenderer.invoke('notes:get', sessionId),
    save: (sessionId: string, text: string) => ipcRenderer.invoke('notes:save', sessionId, text),
  },
  sessions: {
    listByProject: (hash: string) => ipcRenderer.invoke('sessions:listByProject', hash),
    getChat: (hash: string, filename: string) =>
      ipcRenderer.invoke('sessions:getChat', hash, filename),
    getSubagents: (hash: string, filename: string) =>
      ipcRenderer.invoke('sessions:getSubagents', hash, filename),
    getSubagentTranscript: (hash: string, filename: string, agentId: string) =>
      ipcRenderer.invoke('sessions:getSubagentTranscript', hash, filename, agentId),
    getArtifacts: (hash: string, filename: string) =>
      ipcRenderer.invoke('sessions:getArtifacts', hash, filename),
    deleteSession: (requests: Array<{ path: string; required?: boolean }>) =>
      ipcRenderer.invoke('sessions:deleteSession', requests),
    sendMessage: (
      realPath: string,
      sessionId: string,
      message: string,
      model?: string,
      permissionMode?: string,
      messageUuid?: string
    ) =>
      ipcRenderer.invoke(
        'sessions:sendMessage',
        realPath,
        sessionId,
        message,
        model,
        permissionMode,
        messageUuid
      ),
    startMessage: (
      realPath: string,
      message: string,
      model?: string,
      permissionMode?: string,
      messageUuid?: string
    ) =>
      ipcRenderer.invoke(
        'sessions:startMessage',
        realPath,
        message,
        model,
        permissionMode,
        messageUuid
      ),
    stopMessage: () => ipcRenderer.invoke('sessions:stopMessage'),
    endChat: () => ipcRenderer.invoke('sessions:endChat'),
    // A side question (`/btw`) on the live chat session: answered from its
    // context, never added to it. `requestId` lets the renderer cancel it.
    sideQuestion: (
      sessionId: string,
      question: string,
      history: SideQuestionTurn[],
      requestId: string
    ) => ipcRenderer.invoke('sessions:sideQuestion', sessionId, question, history, requestId),
    cancelSideQuestion: (requestId: string) =>
      ipcRenderer.invoke('sessions:cancelSideQuestion', requestId),
    respondPermission: (requestId: string, decision: unknown) =>
      ipcRenderer.invoke('sessions:permissionResponse', requestId, decision),
    onPermissionRequest: (cb: (request: unknown) => void) =>
      subscribe('sessions:permissionRequest', cb),
    // Stream events arrive enveloped with the producing session's id — see the
    // `Chat*Event` types in shared/chat-types.ts (typed renderer-side in useIPC).
    onChatStarted: (cb: (sessionId: string) => void) => subscribe('sessions:chatStarted', cb),
    onChatChunk: (cb: (event: unknown) => void) => subscribe('sessions:chatChunk', cb),
    onChatToolActivity: (cb: (event: unknown) => void) =>
      subscribe('sessions:chatToolActivity', cb),
    onChatMessage: (cb: (event: unknown) => void) => subscribe('sessions:chatMessage', cb),
    onChatContextUsage: (cb: (event: unknown) => void) =>
      subscribe('sessions:chatContextUsage', cb),
    onChatDone: (cb: (event: unknown) => void) => subscribe('sessions:chatDone', cb),
    onChatError: (cb: (event: unknown) => void) => subscribe('sessions:chatError', cb),
  },
  terminal: {
    create: (opts: {
      cwd: string;
      resumeSessionId?: string;
      attachJobId?: string;
      cols?: number;
      rows?: number;
    }) => ipcRenderer.invoke('terminal:create', opts),
    // The same pane on another machine, over the system ssh (#242); output, input
    // and exit ride the channels below like a local terminal's.
    createRemote: (opts: {
      hostId: string;
      mode: 'claude' | 'update';
      dir?: string;
      minVersion?: string;
      cols?: number;
      rows?: number;
    }) => ipcRenderer.invoke('terminal:createRemote', opts),
    write: (id: string, data: string) => ipcRenderer.invoke('terminal:write', id, data),
    resize: (id: string, cols: number, rows: number) =>
      ipcRenderer.invoke('terminal:resize', id, cols, rows),
    kill: (id: string) => ipcRenderer.invoke('terminal:kill', id),
    onData: (cb: (id: string, data: string) => void) => subscribe('terminal:data', cb),
    onExit: (cb: (id: string, exitCode: number) => void) => subscribe('terminal:exit', cb),
  },
  // Saved ssh destinations for the remote terminal (#242) — ClaudeLens state in
  // ~/.claudelens/remote-hosts.json, no credentials.
  remote: {
    listHosts: () => ipcRenderer.invoke('remote:listHosts'),
    saveHost: (input: RemoteHostInput) => ipcRenderer.invoke('remote:saveHost', input),
    deleteHost: (id: string) => ipcRenderer.invoke('remote:deleteHost', id),
    // Lens and Mission Control for the session a remote pane runs (#294), read
    // from the host over a second channel and kept in memory.
    getLensState: (terminalId: string) => ipcRenderer.invoke('remote:getLensState', terminalId),
    answerLens: (terminalId: string, text: string) =>
      ipcRenderer.invoke('remote:answerLens', terminalId, text),
    retryLens: (terminalId: string) => ipcRenderer.invoke('remote:retryLens', terminalId),
    onLensState: (cb: (state: RemoteLensState) => void) => subscribe('remote:lensState', cb),
  },
  clipboard: {
    readText: () => ipcRenderer.invoke('clipboard:readText'),
    writeText: (text: string) => ipcRenderer.invoke('clipboard:writeText', text),
  },
  rules: {
    getByProject: (realPath: string) => ipcRenderer.invoke('rules:getByProject', realPath),
  },
  tasks: {
    getByProject: (hash: string) => ipcRenderer.invoke('tasks:getByProject', hash),
  },
  plans: {
    getByProject: (hash: string) => ipcRenderer.invoke('plans:getByProject', hash),
    // Nessun hash: i piani non collegati vivono nella cartella globale e non
    // appartengono a nessun progetto.
    getUnlinked: () => ipcRenderer.invoke('plans:getUnlinked'),
  },
  workflows: {
    getByProject: (hash: string) => ipcRenderer.invoke('workflows:getByProject', hash),
    getRun: (hash: string, sessionId: string, runId: string) =>
      ipcRenderer.invoke('workflows:getRun', hash, sessionId, runId),
  },
  teams: {
    getByProject: (hash: string) => ipcRenderer.invoke('teams:getByProject', hash),
    getDetail: (hash: string, teamName: string) =>
      ipcRenderer.invoke('teams:getDetail', hash, teamName),
  },
  skills: {
    getGlobal: () => ipcRenderer.invoke('skills:getGlobal'),
    getAll: (realPath: string) => ipcRenderer.invoke('skills:getAll', realPath),
    create: (input: object, projectPath?: string) =>
      ipcRenderer.invoke('skills:create', input, projectPath),
    readFile: (skillPath: string, relPath: string) =>
      ipcRenderer.invoke('skills:readFile', skillPath, relPath),
    writeFile: (skillPath: string, relPath: string, content: string) =>
      ipcRenderer.invoke('skills:writeFile', skillPath, relPath, content),
    openFile: (skillPath: string, relPath: string) =>
      ipcRenderer.invoke('skills:openFile', skillPath, relPath),
  },
  agents: {
    getGlobal: () => ipcRenderer.invoke('agents:getGlobal'),
    getByProject: (realPath: string) => ipcRenderer.invoke('agents:getByProject', realPath),
    create: (input: object, projectPath?: string) =>
      ipcRenderer.invoke('agents:create', input, projectPath),
    dispatchBg: (cwd: string, prompt: string, name?: string, agent?: string, model?: string) =>
      ipcRenderer.invoke('agents:dispatchBg', cwd, prompt, name, agent, model),
    deleteBg: (id: string) => ipcRenderer.invoke('agents:deleteBg', id),
    stopBg: (id: string) => ipcRenderer.invoke('agents:stopBg', id),
    respawnBg: (id: string) => ipcRenderer.invoke('agents:respawnBg', id),
    attachBg: (cwd: string, id: string) => ipcRenderer.invoke('agents:attachBg', cwd, id),
  },
  mcp: {
    getGlobal: () => ipcRenderer.invoke('mcp:getGlobal'),
  },
  plugins: {
    getAll: () => ipcRenderer.invoke('plugins:getAll'),
  },
  studio: {
    getAll: () => ipcRenderer.invoke('studio:getAll'),
    get: (name: string, projectPath?: string) =>
      ipcRenderer.invoke('studio:get', name, projectPath),
    create: (input: object) => ipcRenderer.invoke('studio:create', input),
    save: (input: object, fileName?: string, projectPath?: string, expectedSource?: string) =>
      ipcRenderer.invoke('studio:save', input, fileName, projectPath, expectedSource),
    delete: (name: string, alsoScript?: boolean, projectPath?: string) =>
      ipcRenderer.invoke('studio:delete', name, alsoScript, projectPath),
    preview: (input: object) => ipcRenderer.invoke('studio:preview', input),
    writeScript: (
      fileName: string,
      content: string,
      projectPath?: string,
      expectedSource?: string
    ) => ipcRenderer.invoke('studio:writeScript', fileName, content, projectPath, expectedSource),
  },
  projects: {
    planPurge: (hash: string) => ipcRenderer.invoke('projects:planPurge', hash),
    purge: (hash: string) => ipcRenderer.invoke('projects:purge', hash),
    getDescription: (realPath: string) => ipcRenderer.invoke('projects:getDescription', realPath),
    detectDuplicates: () => ipcRenderer.invoke('projects:detectDuplicates'),
  },
  ai: {
    run: (instruction: string, inputContent: string, projectPath: string) =>
      ipcRenderer.invoke('ai:run', instruction, inputContent, projectPath),
    stop: () => ipcRenderer.invoke('ai:stop'),
    insight: (sessionId: string, kind: string) => ipcRenderer.invoke('ai:insight', sessionId, kind),
    cancelInsight: (sessionId: string) => ipcRenderer.invoke('ai:cancelInsight', sessionId),
    catalog: () => ipcRenderer.invoke('ai:catalog'),
    onChunk: (cb: (chunk: string) => void) => subscribe('ai:chunk', cb),
    onDone: (cb: () => void) => subscribe('ai:done', cb),
    onError: (cb: (error: string) => void) => subscribe('ai:error', cb),
  },
  settings: {
    getCleanupPeriodDays: () => ipcRenderer.invoke('settings:getCleanupPeriodDays'),
  },
  updates: {
    check: () => ipcRenderer.invoke('updates:check'),
    claudeCodeVersion: () => ipcRenderer.invoke('updates:claudeCodeVersion'),
  },
  config: {
    getEffective: (cwd?: string) => ipcRenderer.invoke('config:getEffective', cwd),
  },
  prefs: {
    getAll: () => ipcRenderer.invoke('prefs:getAll'),
    set: (key: string, value: unknown) => ipcRenderer.invoke('prefs:set', key, value),
  },
  notifications: {
    onEvent: (cb: (event: unknown) => void) => subscribe('notifications:event', cb),
    clearBadge: () => ipcRenderer.invoke('notifications:clearBadge'),
    setStatus: (summary: unknown) => ipcRenderer.invoke('notifications:setStatus', summary),
    onRestoreSession: (cb: (instanceId: string) => void) =>
      subscribe('notifications:restoreSession', cb),
  },
  telemetry: {
    isEnabled: () => ipcRenderer.invoke('telemetry:isEnabled'),
    setEnabled: (enabled: boolean) => ipcRenderer.invoke('telemetry:setEnabled', enabled),
    track: (name: string, props?: Record<string, string | number>) =>
      ipcRenderer.invoke('telemetry:track', name, props),
    trackError: (
      error: { name?: string; message: string; stack?: string },
      kind?: 'crash' | 'unhandled' | 'handled',
      severity?: 'fatal' | 'error'
    ) => ipcRenderer.invoke('telemetry:trackError', error, kind, severity),
  },
  // `scopes` = the query namespaces the changed path can have touched (see
  // modules/data-change-scope.ts). `null`/absent means "invalidate everything".
  onDataChanged: (callback: (scopes?: string[] | null) => void) => {
    const handler = (_event: IpcRendererEvent, scopes?: string[] | null) => callback(scopes);
    ipcRenderer.on('data:changed', handler);
    return () => ipcRenderer.removeListener('data:changed', handler);
  },
  live: {
    getActiveSessions: () => ipcRenderer.invoke('live:getActiveSessions'),
    onActiveSessionsChanged: (callback: (sessions: unknown) => void) => {
      const handler = (_event: unknown, data: unknown) => callback(data);
      ipcRenderer.on('live:activeSessions', handler);
      return () => ipcRenderer.removeListener('live:activeSessions', handler);
    },
    getSessions: () => ipcRenderer.invoke('live:getSessions'),
    onBgSessionsChanged: (callback: (sessions: unknown) => void) => {
      const handler = (_event: unknown, data: unknown) => callback(data);
      ipcRenderer.on('live:bgSessions', handler);
      return () => ipcRenderer.removeListener('live:bgSessions', handler);
    },
    getActivity: () => ipcRenderer.invoke('live:getActivity'),
    onSessionActivityChanged: (callback: (activity: unknown) => void) => {
      const handler = (_event: unknown, data: unknown) => callback(data);
      ipcRenderer.on('live:sessionActivity', handler);
      return () => ipcRenderer.removeListener('live:sessionActivity', handler);
    },
    startWatch: (hash: string, sessionId?: string) =>
      ipcRenderer.invoke('live:startWatch', hash, sessionId),
    stopWatch: () => ipcRenderer.invoke('live:stopWatch'),
    onEvent: (cb: (event: unknown) => void) => subscribe('live:event', cb),
    // The watch can start out waiting for a session's transcript to exist; this
    // is how the renderer learns it has actually attached.
    onWatchStatus: (cb: (status: unknown) => void) => subscribe('live:watchStatus', cb),
  },
});
