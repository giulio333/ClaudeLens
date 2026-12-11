import type { FileHistory } from '../../electron/modules/file-history';
import { useQueries, useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { claudeWorktree } from '../components/project/shared/projectName';
import {
  collectMemoryFileChanges,
  type MemoryHistoryTarget,
  type MemoryHistoryEntry,
} from '../components/project/memory/memory-history';
import { keysForScope, scopesFromPayload } from './dataChangeScopes';
import type {
  PromptTemplate,
  PromptTemplateInput,
  PromptCandidates,
} from '../../electron/shared/playbook-types';
import type {
  RemoteHost,
  RemoteHostInput,
  RemoteLaunchMode,
} from '../../electron/shared/remote-host';
import type { RemoteLensState } from '../../electron/shared/remote-session';
import type { StatusSummary } from '../../electron/shared/status-surface';
import {
  AI_SETTINGS_KEY,
  DEFAULT_AI_SETTINGS,
  normalizeAiSettings,
  type AiModelPrice,
  type AiSettings,
  type InsightKind,
  type InsightResult,
} from '../../electron/shared/ai-settings';

import type {
  MemoryTopic,
  TopicInput,
  MemoryData,
  ProjectCost,
  PricingMeta,
  ClaudeMdLayer,
  ClaudeMdHierarchy,
  ChatContentBlock,
  AdvisorConsult,
  ChatMessage,
  SessionSummary,
  ProjectSessionRow,
  ConversationSearchRequest,
  ConversationSearchResult,
  ExchangeOutcome,
  ExchangeRequest,
  VaultLinkAnswer,
  LocalImageAnswer,
  ProjectDirListing,
  ProjectFileAnswer,
  SideQuestionAnswer,
  SideQuestionTurn,
  SubagentMeta,
  SessionArtifacts,
  DeleteRequest,
  DeleteSessionResult,
  ExportSaveResult,
  RuleFile,
  Agent,
  AgentInput,
  Skill,
  SkillFile,
  SkillFileRole,
  SkillInput,
  InstalledPlugin,
  PluginCommand,
  PluginMcpServer,
  PluginHook,
  Blueprint,
  BlueprintDetail,
  BlueprintIssue,
  StudioLibrary,
  McpServer,
  McpStatus,
  McpData,
  LiveEvent,
  ActiveSession,
  SessionActivity,
  TraceMark,
  BgSession,
  Task,
  TaskStatus,
  TaskGroup,
  Plan,
  PlanStatus,
  PlanGroup,
  WorkflowGroup,
  WorkflowRunSummary,
  WorkflowRunDetail,
  WorkflowAgentRow,
  WorkflowPhase,
  TeamSummary,
  TeamDetail,
  TeamMemberInfo,
  TeamMemberTranscript,
  TeamEvent,
  EffectiveConfig,
  InitInfo,
  SettingsSourceEntry,
  PermissionRequest,
  PermissionDecision,
  ToolActivity,
  ChatTurnSummary,
  ChatContextUsage,
  ChatChunkEvent,
  ChatToolActivityEvent,
  ChatMessageEvent,
  ChatContextUsageEvent,
  ChatDoneEvent,
  ChatErrorEvent,
  NotificationEvent,
  LiveWatchStatus,
  PurgePlan,
  PurgeResult,
} from '../types';

// Re-export per backward compatibility — i componenti che importano i tipi da qui continuano a funzionare
export type {
  MemoryTopic,
  TopicInput,
  MemoryData,
  ProjectCost,
  PricingMeta,
  ClaudeMdLayer,
  ClaudeMdHierarchy,
  ChatContentBlock,
  AdvisorConsult,
  ChatMessage,
  SessionSummary,
  SubagentMeta,
  SessionArtifacts,
  DeleteRequest,
  DeleteSessionResult,
  ExportSaveResult,
  RuleFile,
  Agent,
  AgentInput,
  Skill,
  SkillFile,
  SkillFileRole,
  SkillInput,
  InstalledPlugin,
  PluginCommand,
  PluginMcpServer,
  PluginHook,
  Blueprint,
  BlueprintDetail,
  BlueprintIssue,
  StudioLibrary,
  McpServer,
  McpStatus,
  McpData,
  LiveEvent,
  ActiveSession,
  SessionActivity,
  TraceMark,
  BgSession,
  Task,
  TaskStatus,
  TaskGroup,
  Plan,
  PlanStatus,
  PlanGroup,
  WorkflowGroup,
  WorkflowRunSummary,
  WorkflowRunDetail,
  WorkflowAgentRow,
  WorkflowPhase,
  TeamSummary,
  TeamDetail,
  TeamMemberInfo,
  TeamMemberTranscript,
  TeamEvent,
  EffectiveConfig,
  InitInfo,
  SettingsSourceEntry,
  PermissionRequest,
  PermissionDecision,
  ToolActivity,
  ChatTurnSummary,
  ChatContextUsage,
  ChatChunkEvent,
  ChatToolActivityEvent,
  ChatMessageEvent,
  ChatDoneEvent,
  ChatErrorEvent,
};

type IpcResult<T> = { data: T | null; error: string | null };

export interface DuplicateFolder {
  hash: string;
  realPath: string;
  realPathAuthoritative: boolean;
  sessionCount: number;
  lastActivity: string | null;
  memoryTopicCount: number;
  hasMemoryIndex: boolean;
}

export interface DuplicateGroup {
  key: string;
  name: string;
  folders: DuplicateFolder[];
}

/** A project description read out of the project's CLAUDE.md (never written back). */
export interface DerivedDescription {
  text: string;
  source: 'lead' | 'section' | 'prose' | 'title';
  heading?: string;
  filePath: string;
}

declare global {
  interface Window {
    electronAPI: {
      playbook: {
        getTemplates: (hash: string) => Promise<IpcResult<PromptTemplate[]>>;
        getCandidates: (hash: string) => Promise<IpcResult<PromptCandidates>>;
        create: (hash: string, input: PromptTemplateInput) => Promise<IpcResult<PromptTemplate>>;
        promote: (hash: string, input: PromptTemplateInput) => Promise<IpcResult<PromptTemplate>>;
        update: (
          hash: string,
          id: string,
          input: PromptTemplateInput
        ) => Promise<IpcResult<PromptTemplate>>;
        delete: (hash: string, id: string) => Promise<IpcResult<null>>;
        dismiss: (hash: string, text: string) => Promise<IpcResult<null>>;
      };
      notes: {
        get: (sessionId: string) => Promise<IpcResult<string>>;
        save: (sessionId: string, text: string) => Promise<IpcResult<null>>;
      };
      memory: {
        listProjects: () => Promise<IpcResult<Array<{ hash: string; realPath: string }>>>;
        getProject: (hash: string) => Promise<IpcResult<MemoryData>>;
        createTopic: (hash: string, input: TopicInput) => Promise<IpcResult<{ filename: string }>>;
        updateTopic: (
          hash: string,
          filename: string,
          input: TopicInput
        ) => Promise<IpcResult<null>>;
        deleteTopic: (hash: string, filename: string) => Promise<IpcResult<null>>;
      };
      projects: {
        getDescription: (realPath: string) => Promise<IpcResult<DerivedDescription | null>>;
        planPurge: (hash: string) => Promise<IpcResult<PurgePlan>>;
        purge: (hash: string) => Promise<IpcResult<PurgeResult>>;
        detectDuplicates: () => Promise<IpcResult<DuplicateGroup[]>>;
      };
      cost: {
        getSummary: () => Promise<IpcResult<ProjectCost[]>>;
        getByProject: (hash: string) => Promise<IpcResult<ProjectCost>>;
        getPricingMeta: () => Promise<IpcResult<PricingMeta>>;
      };
      claudeMd: {
        getGlobal: () => Promise<IpcResult<string | undefined>>;
        getHierarchy: (realPath: string) => Promise<IpcResult<ClaudeMdHierarchy>>;
        writeGlobal: (content: string) => Promise<IpcResult<null>>;
        writeFile: (filePath: string, content: string) => Promise<IpcResult<null>>;
        deleteGlobal: () => Promise<IpcResult<null>>;
        deleteFile: (filePath: string) => Promise<IpcResult<null>>;
      };
      markdownFile: {
        write: (filePath: string, content: string) => Promise<IpcResult<null>>;
        delete: (filePath: string, opts?: { pruneEmptyDir?: boolean }) => Promise<IpcResult<null>>;
      };
      exportFile: {
        saveMarkdown: (
          defaultFilename: string,
          content: string
        ) => Promise<IpcResult<ExportSaveResult>>;
        savePdf: (defaultFilename: string, html: string) => Promise<IpcResult<ExportSaveResult>>;
      };
      search: {
        conversations: (
          request: ConversationSearchRequest
        ) => Promise<IpcResult<ConversationSearchResult>>;
      };
      exchange: {
        get: (request: ExchangeRequest) => Promise<IpcResult<ExchangeOutcome | null>>;
      };
      images: {
        read: (filePath: string, root?: string) => Promise<IpcResult<LocalImageAnswer>>;
      };
      vault: {
        resolveLinks: (root: string, targets: string[]) => Promise<IpcResult<VaultLinkAnswer[]>>;
        openFile: (root: string, rel: string) => Promise<IpcResult<null>>;
      };
      files: {
        history: (hash: string, rel: string) => Promise<IpcResult<FileHistory>>;
        listDir: (root: string, rel: string) => Promise<IpcResult<ProjectDirListing>>;
        readText: (root: string, rel: string) => Promise<IpcResult<ProjectFileAnswer>>;
      };
      sessions: {
        listByProject: (hash: string) => Promise<IpcResult<SessionSummary[]>>;
        getChat: (hash: string, filename: string) => Promise<IpcResult<ChatMessage[]>>;
        getSubagents: (hash: string, filename: string) => Promise<IpcResult<SubagentMeta[]>>;
        getSubagentTranscript: (
          hash: string,
          filename: string,
          agentId: string
        ) => Promise<IpcResult<ChatMessage[]>>;
        getArtifacts: (hash: string, filename: string) => Promise<IpcResult<SessionArtifacts>>;
        deleteSession: (requests: DeleteRequest[]) => Promise<IpcResult<DeleteSessionResult>>;
        /** `messageUuid`: the prompt bubble's id, written as the row's own. */
        sendMessage: (
          realPath: string,
          sessionId: string,
          message: string,
          model?: string,
          permissionMode?: string,
          messageUuid?: string
        ) => Promise<IpcResult<null>>;
        startMessage: (
          realPath: string,
          message: string,
          model?: string,
          permissionMode?: string,
          messageUuid?: string
        ) => Promise<IpcResult<null>>;
        stopMessage: () => Promise<IpcResult<null>>;
        endChat: () => Promise<IpcResult<null>>;
        sideQuestion: (
          sessionId: string,
          question: string,
          history: SideQuestionTurn[],
          requestId: string
        ) => Promise<IpcResult<SideQuestionAnswer>>;
        cancelSideQuestion: (requestId: string) => Promise<IpcResult<null>>;
        respondPermission: (
          requestId: string,
          decision: PermissionDecision
        ) => Promise<IpcResult<null>>;
        onPermissionRequest: (cb: (request: PermissionRequest) => void) => () => void;
        onChatStarted: (cb: (sessionId: string) => void) => () => void;
        onChatChunk: (cb: (event: ChatChunkEvent) => void) => () => void;
        onChatToolActivity: (cb: (event: ChatToolActivityEvent) => void) => () => void;
        onChatMessage: (cb: (event: ChatMessageEvent) => void) => () => void;
        onChatContextUsage: (cb: (event: ChatContextUsageEvent) => void) => () => void;
        onChatDone: (cb: (event: ChatDoneEvent) => void) => () => void;
        onChatError: (cb: (event: ChatErrorEvent) => void) => () => void;
      };
      terminal: {
        create: (opts: {
          cwd: string;
          resumeSessionId?: string;
          attachJobId?: string;
          cols?: number;
          rows?: number;
        }) => Promise<IpcResult<{ id: string; pid: number }>>;
        createRemote: (opts: {
          hostId: string;
          mode: RemoteLaunchMode;
          dir?: string;
          minVersion?: string;
          cols?: number;
          rows?: number;
        }) => Promise<IpcResult<{ id: string; pid: number }>>;
        write: (id: string, data: string) => Promise<IpcResult<null>>;
        resize: (id: string, cols: number, rows: number) => Promise<IpcResult<null>>;
        kill: (id: string) => Promise<IpcResult<null>>;
        onData: (cb: (id: string, data: string) => void) => () => void;
        onExit: (cb: (id: string, exitCode: number) => void) => () => void;
      };
      remote: {
        listHosts: () => Promise<IpcResult<RemoteHost[]>>;
        saveHost: (input: RemoteHostInput) => Promise<IpcResult<RemoteHost>>;
        deleteHost: (id: string) => Promise<IpcResult<null>>;
        getLensState: (terminalId: string) => Promise<IpcResult<RemoteLensState | null>>;
        answerLens: (terminalId: string, text: string) => Promise<IpcResult<null>>;
        retryLens: (terminalId: string) => Promise<IpcResult<null>>;
        onLensState: (cb: (state: RemoteLensState) => void) => () => void;
      };
      clipboard: {
        readText: () => Promise<IpcResult<string>>;
        writeText: (text: string) => Promise<IpcResult<null>>;
      };
      rules: {
        getByProject: (realPath: string) => Promise<IpcResult<RuleFile[]>>;
      };
      tasks: {
        getByProject: (hash: string) => Promise<IpcResult<TaskGroup[]>>;
      };
      plans: {
        getByProject: (hash: string) => Promise<IpcResult<PlanGroup[]>>;
        getUnlinked: () => Promise<IpcResult<Plan[]>>;
      };
      workflows: {
        getByProject: (hash: string) => Promise<IpcResult<WorkflowGroup[]>>;
        getRun: (
          hash: string,
          sessionId: string,
          runId: string
        ) => Promise<IpcResult<WorkflowRunDetail | null>>;
      };
      teams: {
        getByProject: (hash: string) => Promise<IpcResult<TeamSummary[]>>;
        getDetail: (hash: string, teamName: string) => Promise<IpcResult<TeamDetail | null>>;
      };
      skills: {
        getGlobal: () => Promise<IpcResult<Skill[]>>;
        getAll: (realPath: string) => Promise<IpcResult<Skill[]>>;
        create: (
          input: SkillInput,
          projectPath?: string
        ) => Promise<IpcResult<{ filePath: string }>>;
        readFile: (skillPath: string, relPath: string) => Promise<IpcResult<string>>;
        writeFile: (
          skillPath: string,
          relPath: string,
          content: string
        ) => Promise<IpcResult<null>>;
        openFile: (skillPath: string, relPath: string) => Promise<IpcResult<null>>;
      };
      agents: {
        getGlobal: () => Promise<IpcResult<Agent[]>>;
        getByProject: (realPath: string) => Promise<IpcResult<Agent[]>>;
        create: (
          input: AgentInput,
          projectPath?: string
        ) => Promise<IpcResult<{ filePath: string }>>;
        dispatchBg: (
          cwd: string,
          prompt: string,
          name?: string,
          agent?: string,
          model?: string
        ) => Promise<IpcResult<null>>;
        deleteBg: (id: string) => Promise<IpcResult<string>>;
        stopBg: (id: string) => Promise<IpcResult<string>>;
        respawnBg: (id: string) => Promise<IpcResult<string>>;
        attachBg: (cwd: string, id: string) => Promise<IpcResult<null>>;
      };
      mcp: {
        getGlobal: () => Promise<IpcResult<McpData>>;
      };
      plugins: {
        getAll: () => Promise<IpcResult<InstalledPlugin[]>>;
      };
      studio: {
        getAll: () => Promise<IpcResult<StudioLibrary>>;
        get: (name: string, projectPath?: string) => Promise<IpcResult<BlueprintDetail>>;
        create: (input: Blueprint) => Promise<IpcResult<{ scriptPath: string; script: string }>>;
        save: (
          input: Blueprint,
          fileName?: string,
          projectPath?: string,
          expectedSource?: string
        ) => Promise<IpcResult<{ scriptPath: string; script: string }>>;
        delete: (
          name: string,
          alsoScript?: boolean,
          projectPath?: string
        ) => Promise<IpcResult<null>>;
        preview: (
          input: Blueprint
        ) => Promise<IpcResult<{ script: string; issues: BlueprintIssue[] }>>;
        writeScript: (
          fileName: string,
          content: string,
          projectPath?: string,
          expectedSource?: string
        ) => Promise<IpcResult<{ path: string }>>;
      };
      ai: {
        run: (
          instruction: string,
          inputContent: string,
          projectPath: string
        ) => Promise<IpcResult<null>>;
        stop: () => Promise<IpcResult<null>>;
        insight: (sessionId: string, kind: InsightKind) => Promise<IpcResult<InsightResult>>;
        cancelInsight: (sessionId: string) => Promise<IpcResult<null>>;
        catalog: () => Promise<IpcResult<AiModelPrice[]>>;
        onChunk: (cb: (chunk: string) => void) => () => void;
        onDone: (cb: () => void) => () => void;
        onError: (cb: (error: string) => void) => () => void;
      };
      settings: {
        getCleanupPeriodDays: () => Promise<IpcResult<number>>;
      };
      updates: {
        check: () => Promise<IpcResult<UpdateInfo>>;
        claudeCodeVersion: () => Promise<IpcResult<{ version: string | null }>>;
      };
      config: {
        getEffective: (cwd?: string) => Promise<IpcResult<EffectiveConfig>>;
      };
      prefs: {
        getAll: () => Promise<IpcResult<Record<string, unknown>>>;
        set: (key: string, value: unknown) => Promise<IpcResult<boolean>>;
      };
      notifications: {
        onEvent: (cb: (event: NotificationEvent) => void) => () => void;
        clearBadge: () => Promise<IpcResult<boolean>>;
        /** The open sessions for the menu bar and the Dock; null clears both. */
        setStatus: (summary: StatusSummary | null) => Promise<IpcResult<boolean>>;
        /** A menu bar row was picked: bring that instance's tab on screen. */
        onRestoreSession: (cb: (instanceId: string) => void) => () => void;
      };
      telemetry: {
        isEnabled: () => Promise<IpcResult<boolean>>;
        setEnabled: (enabled: boolean) => Promise<IpcResult<boolean>>;
        track: (
          name: string,
          props?: Record<string, string | number>
        ) => Promise<IpcResult<boolean>>;
        trackError: (
          error: { name?: string; message: string; stack?: string },
          kind?: 'crash' | 'unhandled' | 'handled',
          severity?: 'fatal' | 'error'
        ) => Promise<IpcResult<boolean>>;
      };
      onDataChanged: (callback: (scopes?: string[] | null) => void) => () => void;
      live: {
        getActiveSessions: () => Promise<IpcResult<ActiveSession[]>>;
        onActiveSessionsChanged: (cb: (sessions: ActiveSession[]) => void) => () => void;
        getSessions: () => Promise<IpcResult<BgSession[]>>;
        onBgSessionsChanged: (cb: (sessions: BgSession[]) => void) => () => void;
        getActivity: () => Promise<IpcResult<SessionActivity[]>>;
        onSessionActivityChanged: (cb: (activity: SessionActivity[]) => void) => () => void;
        startWatch: (
          hash: string,
          sessionId?: string
        ) => Promise<IpcResult<LiveWatchStatus & { started: boolean }>>;
        stopWatch: () => Promise<IpcResult<null>>;
        onEvent: (cb: (event: unknown) => void) => () => void;
        onWatchStatus: (cb: (status: LiveWatchStatus) => void) => () => void;
      };
    };
  }
}

async function unwrap<T>(promise: Promise<IpcResult<T>>): Promise<T> {
  const result = await promise;
  if (result.error) throw new Error(result.error);
  return result.data as T;
}

type PlaybookChange =
  | { kind: 'create' | 'promote'; input: PromptTemplateInput }
  | { kind: 'update'; id: string; input: PromptTemplateInput }
  | { kind: 'delete'; id: string }
  | { kind: 'dismiss'; text: string };

/** Mounted only inside the open Playbook panel: no session watcher or focus refetch. */
export function usePromptPlaybook(hash: string, enabled = true) {
  const client = useQueryClient();
  const templates = useQuery({
    queryKey: ['playbook:templates', hash],
    queryFn: () => unwrap(window.electronAPI.playbook.getTemplates(hash)),
    enabled,
    staleTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const candidates = useQuery({
    queryKey: ['playbook:candidates', hash],
    queryFn: () => unwrap(window.electronAPI.playbook.getCandidates(hash)),
    enabled,
    staleTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const change = useMutation({
    mutationFn: async (action: PlaybookChange) => {
      const api = window.electronAPI.playbook;
      switch (action.kind) {
        case 'create':
        case 'promote':
          return unwrap(api[action.kind](hash, action.input));
        case 'update':
          return unwrap(api.update(hash, action.id, action.input));
        case 'delete':
          return unwrap(api.delete(hash, action.id));
        case 'dismiss':
          return unwrap(api.dismiss(hash, action.text));
      }
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['playbook:templates', hash] });
      void client.invalidateQueries({ queryKey: ['playbook:candidates', hash] });
    },
  });
  return { templates, candidates, change };
}

/** A session's scratchpad (`~/.claudelens/notes/<id>.md`). Only the app writes
 *  it, so nothing refetches it: the panel seeds itself once and every save puts
 *  the new text in the cache, where the rail badge reads it. */
export function useSessionNotes(sessionId: string | null | undefined) {
  return useQuery({
    queryKey: ['notes', sessionId],
    queryFn: () => unwrap(window.electronAPI.notes.get(sessionId!)),
    enabled: !!sessionId,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

export function saveSessionNotes(sessionId: string, text: string): Promise<null> {
  return unwrap(window.electronAPI.notes.save(sessionId, text));
}

/** One Notes AI run (Summary or To-dos) over the session's transcript. */
export function runSessionInsight(sessionId: string, kind: InsightKind): Promise<InsightResult> {
  return unwrap(window.electronAPI.ai.insight(sessionId, kind));
}

export function cancelSessionInsight(sessionId: string): Promise<null> {
  return unwrap(window.electronAPI.ai.cancelInsight(sessionId));
}

/** The Notes AI settings (`cl-ai`), through the same normaliser the main uses. */
export function useAiSettings() {
  return useQuery({
    queryKey: ['prefs:ai'],
    queryFn: async (): Promise<AiSettings> =>
      normalizeAiSettings((await unwrap(window.electronAPI.prefs.getAll()))[AI_SETTINGS_KEY]),
    staleTime: Infinity,
  });
}

/** Some of the settings, or a function of the current ones. */
export type AiSettingsPatch = Partial<AiSettings> | ((current: AiSettings) => Partial<AiSettings>);

/** A save merges into the cache at once, before the IPC round-trip, so two quick
 *  changes in different rows never overwrite each other. A failed write rereads
 *  the file instead of showing what was not saved. */
export function useSetAiSettings() {
  const qc = useQueryClient();
  const { mutate, isPending } = useMutation({
    mutationFn: (next: AiSettings) => unwrap(window.electronAPI.prefs.set(AI_SETTINGS_KEY, next)),
    onError: () => qc.invalidateQueries({ queryKey: ['prefs:ai'] }),
  });
  const save = (patch: AiSettingsPatch) => {
    const current = qc.getQueryData<AiSettings>(['prefs:ai']) ?? DEFAULT_AI_SETTINGS;
    const next = { ...current, ...(typeof patch === 'function' ? patch(current) : patch) };
    qc.setQueryData(['prefs:ai'], next);
    mutate(next);
  };
  return { save, isPending };
}

export function useAiCatalog() {
  return useQuery({
    queryKey: ['ai:catalog'],
    queryFn: () => unwrap(window.electronAPI.ai.catalog()),
    staleTime: Infinity,
  });
}

export function copyPromptText(text: string): Promise<null> {
  return unwrap(window.electronAPI.clipboard.writeText(text));
}

export function useMemoryProjects() {
  return useQuery({
    queryKey: ['memory:projects'],
    queryFn: () => unwrap(window.electronAPI.memory.listProjects()),
  });
}

export function useDuplicateProjects() {
  return useQuery({
    queryKey: ['projects:duplicates'],
    queryFn: () => unwrap(window.electronAPI.projects.detectDuplicates()),
  });
}

export function useMemoryProject(hash: string | null) {
  return useQuery({
    queryKey: ['memory:project', hash],
    queryFn: () => unwrap(window.electronAPI.memory.getProject(hash!)),
    enabled: hash !== null,
  });
}

export function useCostSummary() {
  return useQuery({
    queryKey: ['cost:summary'],
    queryFn: () => unwrap(window.electronAPI.cost.getSummary()),
  });
}

export function usePricingMeta() {
  return useQuery({
    queryKey: ['cost:pricingMeta'],
    queryFn: () => unwrap(window.electronAPI.cost.getPricingMeta()),
    staleTime: Infinity,
  });
}

export function useClaudeMdHierarchy(realPath: string | null) {
  return useQuery({
    queryKey: ['claudeMd:hierarchy', realPath],
    queryFn: () => unwrap(window.electronAPI.claudeMd.getHierarchy(realPath!)),
    enabled: realPath !== null,
  });
}

export function useGlobalClaudeMd() {
  return useQuery({
    queryKey: ['claudeMd:global'],
    queryFn: () => unwrap(window.electronAPI.claudeMd.getGlobal()),
  });
}

export function useWriteGlobalClaudeMd() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (content: string) => unwrap(window.electronAPI.claudeMd.writeGlobal(content)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['claudeMd:global'] });
      qc.invalidateQueries({ queryKey: ['claudeMd:hierarchy'] });
    },
  });
}

export function useWriteMarkdownFile(invalidateKeys: string[] = []) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ filePath, content }: { filePath: string; content: string }) =>
      unwrap(window.electronAPI.markdownFile.write(filePath, content)),
    onSuccess: () => {
      invalidateKeys.forEach(k => qc.invalidateQueries({ queryKey: [k] }));
    },
  });
}

export function useDeleteMarkdownFile(invalidateKeys: string[] = []) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ filePath, pruneEmptyDir }: { filePath: string; pruneEmptyDir?: boolean }) =>
      unwrap(
        window.electronAPI.markdownFile.delete(
          filePath,
          pruneEmptyDir ? { pruneEmptyDir } : undefined
        )
      ),
    onSuccess: () => {
      invalidateKeys.forEach(k => qc.invalidateQueries({ queryKey: [k] }));
    },
  });
}

export function useDeleteClaudeMdFile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (filePath: string | null) =>
      unwrap(
        filePath
          ? window.electronAPI.claudeMd.deleteFile(filePath)
          : window.electronAPI.claudeMd.deleteGlobal()
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['claudeMd:global'] });
      qc.invalidateQueries({ queryKey: ['claudeMd:hierarchy'] });
    },
  });
}

export function saveMarkdownExport(
  defaultFilename: string,
  content: string
): Promise<ExportSaveResult> {
  return unwrap(window.electronAPI.exportFile.saveMarkdown(defaultFilename, content));
}

export function savePdfExport(defaultFilename: string, html: string): Promise<ExportSaveResult> {
  return unwrap(window.electronAPI.exportFile.savePdf(defaultFilename, html));
}

export function useWriteClaudeMdFile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ filePath, content }: { filePath: string; content: string }) =>
      unwrap(window.electronAPI.claudeMd.writeFile(filePath, content)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['claudeMd:global'] });
      qc.invalidateQueries({ queryKey: ['claudeMd:hierarchy'] });
    },
  });
}

export function useProjectRules(realPath: string | null) {
  return useQuery({
    queryKey: ['rules:project', realPath],
    queryFn: () => unwrap(window.electronAPI.rules.getByProject(realPath!)),
    enabled: realPath !== null,
  });
}

function sessionListQuery(hash: string | null) {
  return {
    queryKey: ['sessions:project', hash],
    queryFn: () => unwrap(window.electronAPI.sessions.listByProject(hash!)),
    enabled: hash !== null,
  };
}

export function useSessionList(hash: string | null) {
  return useQuery(sessionListQuery(hash));
}

const EMPTY_SESSION_ROWS: ProjectSessionRow[] = [];

// Each query is still scoped to the transcript's own project. Only the project
// session lists combine the results, so analytics and other consumers stay local.
export function useProjectSessionRows(
  project: { hash: string; realPath: string },
  includeWorktrees = true
) {
  const { data: projects } = useMemoryProjects();
  const { data: ownSessions = EMPTY_SESSION_ROWS } = useSessionList(project.hash);
  const worktrees = useMemo(
    () =>
      includeWorktrees
        ? (projects ?? []).flatMap(p => {
            const worktree = claudeWorktree(p.realPath);
            return worktree?.parentPath === project.realPath
              ? [{ project: p, name: worktree.name }]
              : [];
          })
        : [],
    [projects, project.realPath, includeWorktrees]
  );
  const combine = useCallback(
    (results: { data?: SessionSummary[] }[]) =>
      results.flatMap(({ data }, i) => (data ?? []).map(s => ({ ...s, worktree: worktrees[i] }))),
    [worktrees]
  );
  const worktreeRows = useQueries({
    queries: worktrees.map(w => sessionListQuery(w.project.hash)),
    combine,
  });
  const rows = useMemo<ProjectSessionRow[]>(
    () =>
      worktreeRows.length === 0
        ? ownSessions
        : [...ownSessions, ...worktreeRows].sort(
            (a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0)
          ),
    [ownSessions, worktreeRows]
  );
  return { rows, ownSessions };
}

/**
 * Full-text search across the transcripts on disk.
 *
 * Deliberately NOT invalidated by `useDataChangedRefetch`: a result set is a
 * snapshot of a scan, and re-running it on every `data:changed` would put a
 * pass over the whole history behind every append of every live session — the
 * exact cost the reader caches exist to remove. The user re-runs it by asking
 * again.
 *
 * `enabled` is what keeps a half-typed word from starting a scan: the caller
 * submits, it doesn't stream keystrokes in.
 */
export function useConversationSearch(request: ConversationSearchRequest | null) {
  return useQuery({
    queryKey: ['search:conversations', request],
    queryFn: () => unwrap(window.electronAPI.search.conversations(request!)),
    enabled: request !== null,
    // A scan is expensive and its answer doesn't rot in seconds; keep it for the
    // back-and-forth between a result and the session it points at.
    staleTime: 60_000,
    // The scan already reports what it could not read; a retry would just run
    // the whole pass again for the same answer.
    retry: false,
  });
}

/**
 * The exchange a message received from another session belongs to (#280).
 *
 * Unlike search, this IS refetched on `data:changed` (`exchange:get` sits under
 * the `sessions` scope): an exchange is live — the other side may answer while
 * it is on screen — and the reader remembers each transcript under its stamp,
 * so a refetch stats the corpus and re-reads only what grew.
 */
export function useExchange(request: ExchangeRequest | null) {
  return useQuery({
    queryKey: ['exchange:get', request],
    queryFn: () => unwrap(window.electronAPI.exchange.get(request!)),
    enabled: request !== null,
    // The answer says what it rests on; a retry would run the same pass again.
    retry: false,
  });
}

export function useProjectTasks(hash: string | null) {
  return useQuery({
    queryKey: ['tasks:project', hash],
    queryFn: () => unwrap(window.electronAPI.tasks.getByProject(hash!)),
    enabled: hash !== null,
  });
}

export function useProjectPlans(hash: string | null) {
  return useQuery({
    queryKey: ['plans:project', hash],
    queryFn: () => unwrap(window.electronAPI.plans.getByProject(hash!)),
    enabled: hash !== null,
  });
}

// I piani di ~/.claude/plans che nessuna sessione referenzia. Chiave SENZA hash:
// la cartella è globale e "non collegato" è calcolato sull'intera installazione,
// quindi la stessa lista serve ogni progetto da una sola entry di cache.
export function useUnlinkedPlans() {
  return useQuery({
    queryKey: ['plans:unlinked'],
    queryFn: () => unwrap(window.electronAPI.plans.getUnlinked()),
  });
}

// The workflows/teams readers deliberately skip mid-write JSON (state files and
// sidecars are rewritten continuously during a live run), so a refetch fired by
// data:changed can transiently resolve empty/null and flash an already-populated
// view to "empty"/"not found" — same failure mode keepLastGood guards for chat.
export function useProjectWorkflows(hash: string | null) {
  const qc = useQueryClient();
  const key = ['workflows:project', hash];
  return useQuery({
    queryKey: key,
    queryFn: async () =>
      keepLastGood(qc, key, await unwrap(window.electronAPI.workflows.getByProject(hash!))),
    enabled: hash !== null,
  });
}

// Full run detail, re-read on demand (watcher-live via useDataChangedRefetch).
export function useWorkflowRun(
  hash: string | null,
  sessionId: string | null,
  runId: string | null
) {
  const qc = useQueryClient();
  const key = ['workflows:run', hash, sessionId, runId];
  return useQuery({
    queryKey: key,
    queryFn: async () =>
      keepLastGoodValue(
        qc,
        key,
        await unwrap(window.electronAPI.workflows.getRun(hash!, sessionId!, runId!))
      ),
    enabled: hash !== null && sessionId !== null && runId !== null,
  });
}

export function useProjectTeams(hash: string | null) {
  const qc = useQueryClient();
  const key = ['teams:project', hash];
  return useQuery({
    queryKey: key,
    queryFn: async () =>
      keepLastGood(qc, key, await unwrap(window.electronAPI.teams.getByProject(hash!))),
    enabled: hash !== null,
  });
}

// Full team detail, re-read on demand (watcher-live via useDataChangedRefetch).
export function useTeamDetail(hash: string | null, teamName: string | null) {
  const qc = useQueryClient();
  const key = ['teams:detail', hash, teamName];
  return useQuery({
    queryKey: key,
    queryFn: async () =>
      keepLastGoodValue(
        qc,
        key,
        await unwrap(window.electronAPI.teams.getDetail(hash!, teamName!))
      ),
    enabled: hash !== null && teamName !== null,
  });
}

// Inventario degli artefatti di una sessione (transcript, sub-agenti, task, piani).
// On-demand: abilitato solo quando il dialog di conferma è aperto.
export function useSessionArtifacts(hash: string | null, filename: string | null) {
  return useQuery({
    queryKey: ['sessions:artifacts', hash, filename],
    queryFn: () => unwrap(window.electronAPI.sessions.getArtifacts(hash!, filename!)),
    enabled: hash !== null && filename !== null,
    staleTime: 0,
    gcTime: 0,
  });
}

export function useDeleteSession(hash: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (requests: DeleteRequest[]) =>
      unwrap(window.electronAPI.sessions.deleteSession(requests)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sessions:project', hash] });
      qc.invalidateQueries({ queryKey: ['tasks:project', hash] });
      qc.invalidateQueries({ queryKey: ['plans:project', hash] });
      // The deleted .jsonl is the cost source for this project — refresh the
      // cost rollups it fed so the figures don't keep counting a gone session.
      qc.invalidateQueries({ queryKey: ['cost:summary'] });
      qc.invalidateQueries({ queryKey: ['cost:project', hash] });
    },
  });
}

export function useCleanupPeriodDays() {
  return useQuery({
    queryKey: ['settings:cleanupPeriodDays'],
    queryFn: () => unwrap(window.electronAPI.settings.getCleanupPeriodDays()),
    staleTime: 60_000,
  });
}

// Anonymous usage telemetry (Aptabase) opt-out toggle. Default ON; the toggle
// takes effect immediately in the main process (no restart). See PRIVACY.md.
export function useTelemetryEnabled() {
  return useQuery({
    queryKey: ['telemetry:enabled'],
    queryFn: () => unwrap(window.electronAPI.telemetry.isEnabled()),
    staleTime: Infinity,
  });
}

export function useSetTelemetryEnabled() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) => unwrap(window.electronAPI.telemetry.setEnabled(enabled)),
    onSuccess: (_data, enabled) => {
      qc.setQueryData(['telemetry:enabled'], enabled);
    },
  });
}

// ─── Update check (GitHub releases) ──────────────────────────────────────────
// One check per app run (staleTime Infinity); Settings → General re-checks via
// refetch(). Mirrors electron/modules/update-checker.ts. A failed check throws
// — the banner stays silent on error, Settings shows "couldn't check".
export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseName: string | null;
  releaseUrl: string;
  publishedAt: string | null;
}

export function useUpdateCheck() {
  return useQuery({
    queryKey: ['updates:check'],
    queryFn: () => unwrap(window.electronAPI.updates.check()),
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

// Per-version "skip" for the update notice, persisted in
// ~/.claudelens/preferences.json so a skipped release stays quiet across
// launches (the next release shows the notice again).
const UPDATE_SKIPPED_KEY = 'cl-update-skipped-version';

export function useSkippedUpdateVersion() {
  return useQuery({
    queryKey: ['prefs:update-skipped'],
    queryFn: async (): Promise<string | null> => {
      const all = await unwrap(window.electronAPI.prefs.getAll());
      const v = all[UPDATE_SKIPPED_KEY];
      return typeof v === 'string' ? v : null;
    },
    staleTime: Infinity,
  });
}

export function useSkipUpdateVersion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (version: string) =>
      unwrap(window.electronAPI.prefs.set(UPDATE_SKIPPED_KEY, version)),
    onSuccess: (_data, version) => {
      qc.setQueryData(['prefs:update-skipped'], version);
    },
  });
}

// Per-version dismissal of the "What's New" popup (src/data/whats-new.ts),
// same shape as the app-update skip: seeing it marks the CURRENT app version
// as seen, so the next release (whose version differs) shows it again.
const WHATS_NEW_SEEN_KEY = 'cl-whatsnew-seen-version';

export function useWhatsNewSeenVersion() {
  return useQuery({
    queryKey: ['prefs:whatsnew-seen'],
    queryFn: async (): Promise<string | null> => {
      const all = await unwrap(window.electronAPI.prefs.getAll());
      const v = all[WHATS_NEW_SEEN_KEY];
      return typeof v === 'string' ? v : null;
    },
    staleTime: Infinity,
  });
}

export function useMarkWhatsNewSeen() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (version: string) =>
      unwrap(window.electronAPI.prefs.set(WHATS_NEW_SEEN_KEY, version)),
    onSuccess: (_data, version) => {
      qc.setQueryData(['prefs:whatsnew-seen'], version);
    },
  });
}

// Installed Claude Code CLI version (`claude --version`), read once per run.
// Feeds the launch notice that suggests updating when the CLI is older than
// the `claudeCodeVersion` this build expects. A failed read throws — the
// notice stays silent rather than guessing.
export function useClaudeCodeVersion() {
  return useQuery({
    queryKey: ['updates:claude-code-version'],
    queryFn: () => unwrap(window.electronAPI.updates.claudeCodeVersion()),
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

// Per-version dismissal of that notice, same shape as the app-update skip:
// dismissing pins the *required* version, so the notice comes back the next
// time ClaudeLens raises the bar.
const CLI_UPDATE_DISMISSED_KEY = 'cl-cli-update-dismissed-version';

export function useDismissedCliUpdate() {
  return useQuery({
    queryKey: ['prefs:cli-update-dismissed'],
    queryFn: async (): Promise<string | null> => {
      const all = await unwrap(window.electronAPI.prefs.getAll());
      const v = all[CLI_UPDATE_DISMISSED_KEY];
      return typeof v === 'string' ? v : null;
    },
    staleTime: Infinity,
  });
}

export function useDismissCliUpdate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (version: string) =>
      unwrap(window.electronAPI.prefs.set(CLI_UPDATE_DISMISSED_KEY, version)),
    onSuccess: (_data, version) => {
      qc.setQueryData(['prefs:cli-update-dismissed'], version);
    },
  });
}

// Notification preferences (master switch + OS-mirror toggle). Persisted in
// ~/.claudelens/preferences.json via the generic prefs store; the main process
// reads them live when gating each notification (instant, no restart).
// `surface` is the session state in the menu bar and the Dock, which the
// renderer gates itself: with it off, StatusMirror sends nothing to show.
export interface NotifyPrefs {
  enabled: boolean;
  os: boolean;
  surface: boolean;
}
const NOTIFY_PREF_KEYS: Record<keyof NotifyPrefs, string> = {
  enabled: 'cl-notify-enabled',
  os: 'cl-notify-os',
  surface: 'cl-status-surface',
};

export function useNotifyPrefs() {
  return useQuery({
    queryKey: ['prefs:notify'],
    queryFn: async (): Promise<NotifyPrefs> => {
      const all = await unwrap(window.electronAPI.prefs.getAll());
      const flag = (key: keyof NotifyPrefs) => {
        const v = all[NOTIFY_PREF_KEYS[key]];
        return typeof v === 'boolean' ? v : true;
      };
      return { enabled: flag('enabled'), os: flag('os'), surface: flag('surface') };
    },
    staleTime: Infinity,
  });
}

export function useSetNotifyPref() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ key, value }: { key: keyof NotifyPrefs; value: boolean }) =>
      unwrap(window.electronAPI.prefs.set(NOTIFY_PREF_KEYS[key], value)),
    onSuccess: (_data, { key, value }) => {
      qc.setQueryData(['prefs:notify'], (prev: NotifyPrefs | undefined) => ({
        enabled: true,
        os: true,
        surface: true,
        ...prev,
        [key]: value,
      }));
    },
  });
}

// The transcript `.jsonl` is read through the Agent SDK on every `data:changed`,
// but the live terminal is appending/rewriting that same file continuously.
// Reading mid-write occasionally yields an empty array, which would clobber an
// already-populated view (chat content vanishes, running agents drop out of the
// rail) until the next refetch lands on a clean moment. Treat a transient empty
// result as "no new data" when we already hold a populated value: keep the last
// good data instead of flashing to the empty state. A genuinely empty session
// (prev also empty) is unaffected; a remount always re-reads from scratch.
function keepLastGood<T>(qc: ReturnType<typeof useQueryClient>, key: unknown[], next: T[]): T[] {
  if (next.length > 0) return next;
  const prev = qc.getQueryData<T[]>(key);
  return prev && prev.length > 0 ? prev : next;
}

// Single-object variant: a transient null (state file mid-write) must not
// replace an already-loaded detail with "not found".
function keepLastGoodValue<T>(
  qc: ReturnType<typeof useQueryClient>,
  key: unknown[],
  next: T | null
): T | null {
  if (next !== null) return next;
  return qc.getQueryData<T>(key) ?? null;
}

export function useChatSession(hash: string, filename: string | null) {
  const qc = useQueryClient();
  const key = ['sessions:chat', hash, filename];
  return useQuery({
    queryKey: key,
    queryFn: async () =>
      keepLastGood(qc, key, await unwrap(window.electronAPI.sessions.getChat(hash, filename!))),
    enabled: filename !== null,
  });
}

/** Scan on demand, one transcript at a time, keeping only changes to this file. */
export function useMemoryFileHistory(hash: string, target: MemoryHistoryTarget) {
  return useQuery({
    queryKey: ['memory:file-history', hash, target],
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async ({ signal }) => {
      const sessions = await unwrap(window.electronAPI.sessions.listByProject(hash));
      const entries: MemoryHistoryEntry[] = [];
      let unreadable = 0;
      for (const session of sessions) {
        signal.throwIfAborted();
        let messages: ChatMessage[] | null;
        try {
          messages = await unwrap(window.electronAPI.sessions.getChat(hash, session.filename));
        } catch {
          unreadable++;
          continue;
        }
        signal.throwIfAborted();
        if (messages === null) {
          unreadable++;
          continue;
        }
        entries.push(...collectMemoryFileChanges(messages, target, session));
      }
      return {
        entries: entries.sort((a, b) => b.timestamp.localeCompare(a.timestamp)),
        unreadable,
      };
    },
  });
}

export function useSessionSubagents(hash: string, filename: string | null) {
  const qc = useQueryClient();
  const key = ['sessions:subagents', hash, filename];
  return useQuery({
    queryKey: key,
    queryFn: async () =>
      keepLastGood(
        qc,
        key,
        await unwrap(window.electronAPI.sessions.getSubagents(hash, filename!))
      ),
    enabled: filename !== null,
  });
}

export function useSubagentTranscript(
  hash: string,
  filename: string | null,
  agentId: string | null
) {
  return useQuery({
    queryKey: ['sessions:subagentTranscript', hash, filename, agentId],
    queryFn: () =>
      unwrap(window.electronAPI.sessions.getSubagentTranscript(hash, filename!, agentId!)),
    enabled: filename !== null && agentId !== null,
  });
}

// Background-agent sessions (~/.claude/jobs + daemon/roster): the main pushes
// the fresh list via watcher; the slow refetch is just a safety net for a lost
// push or a dead pid whose state.json never changed.
export function useLiveSessions() {
  const qc = useQueryClient();
  useEffect(
    () =>
      window.electronAPI.live.onBgSessionsChanged(sessions =>
        qc.setQueryData(['live:sessions'], sessions)
      ),
    [qc]
  );
  return useQuery({
    queryKey: ['live:sessions'],
    queryFn: () => unwrap(window.electronAPI.live.getSessions()),
    refetchInterval: 15000,
  });
}

// Sessioni Claude attive (registro ~/.claude/sessions): il main pusha gli
// aggiornamenti via watcher, il refetch lento fa solo da rete di sicurezza
// (es. watcher perso o pid morto senza unlink del file).
export function useActiveSessions() {
  const qc = useQueryClient();
  useEffect(
    () =>
      window.electronAPI.live.onActiveSessionsChanged(sessions =>
        qc.setQueryData(['live:activeSessions'], sessions)
      ),
    [qc]
  );
  return useQuery({
    queryKey: ['live:activeSessions'],
    queryFn: () => unwrap(window.electronAPI.live.getActiveSessions()),
    refetchInterval: 15000,
  });
}

// What each live session is doing, folded from its transcript tail by the main
// process. Pushed on its own channel (never `data:changed`, which would
// invalidate every query cache on every tool call of every session); the slow
// refetch only covers a lost push.
export function useSessionActivity() {
  const qc = useQueryClient();
  useEffect(
    () =>
      window.electronAPI.live.onSessionActivityChanged(activity =>
        qc.setQueryData(['live:sessionActivity'], activity)
      ),
    [qc]
  );
  return useQuery({
    queryKey: ['live:sessionActivity'],
    queryFn: () => unwrap(window.electronAPI.live.getActivity()),
    refetchInterval: 15000,
  });
}

export function useUpdateTopic(hash: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ filename, input }: { filename: string; input: TopicInput }) =>
      unwrap(window.electronAPI.memory.updateTopic(hash, filename, input)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['memory:project', hash] }),
  });
}

export function useDeleteTopic(hash: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (filename: string) => unwrap(window.electronAPI.memory.deleteTopic(hash, filename)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['memory:project', hash] }),
  });
}

// Saved ssh destinations for the remote terminal (#242). ClaudeLens state, not
// `~/.claude`, so no watcher scope owns the key: only these mutations move it.
export function useRemoteHosts() {
  return useQuery({
    queryKey: ['remote:hosts'],
    queryFn: () => unwrap(window.electronAPI.remote.listHosts()),
  });
}

export function useSaveRemoteHost() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: RemoteHostInput) => unwrap(window.electronAPI.remote.saveHost(input)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['remote:hosts'] }),
  });
}

export function useDeleteRemoteHost() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => unwrap(window.electronAPI.remote.deleteHost(id)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['remote:hosts'] }),
  });
}

/**
 * What the Lens knows about the session a remote pane runs (#294), pushed by the
 * main process as it reads the host. Not React Query: the rows are another
 * machine's, held in the main process' memory, and nothing on disk here changes
 * with them — so no watcher scope could invalidate a query for them. The
 * snapshot fetched on mount covers a push that landed before the subscription,
 * and the revision keeps a late snapshot from replacing a newer push.
 */
export function useRemoteLens(terminalId: string | null): RemoteLensState | null {
  const [state, setState] = useState<RemoteLensState | null>(null);
  useEffect(() => {
    if (!terminalId) return;
    let active = true;
    const keep = (next: RemoteLensState | null) => {
      if (!active || !next || next.terminalId !== terminalId) return;
      setState(prev =>
        prev && prev.terminalId === terminalId && prev.revision >= next.revision ? prev : next
      );
    };
    const unsubscribe = window.electronAPI.remote.onLensState(keep);
    window.electronAPI.remote
      .getLensState(terminalId)
      .then(res => keep(res.data))
      .catch(() => {});
    return () => {
      active = false;
      unsubscribe();
    };
  }, [terminalId]);
  return state && state.terminalId === terminalId ? state : null;
}

export function useGlobalSkills() {
  return useQuery({
    queryKey: ['skills:global'],
    queryFn: () => unwrap(window.electronAPI.skills.getGlobal()),
  });
}

export function useAllSkills(realPath: string | null) {
  return useQuery({
    queryKey: ['skills:all', realPath],
    queryFn: () => unwrap(window.electronAPI.skills.getAll(realPath!)),
    enabled: realPath !== null,
  });
}

/** `enabled: false` for a session of another machine (#294), whose agents are
 *  not this machine's. */
export function useGlobalAgents(enabled = true) {
  return useQuery({
    queryKey: ['agents:global'],
    queryFn: () => unwrap(window.electronAPI.agents.getGlobal()),
    enabled,
  });
}

export function useGlobalMcp() {
  return useQuery({
    queryKey: ['mcp:global'],
    queryFn: () => unwrap(window.electronAPI.mcp.getGlobal()),
  });
}

/** `enabled: false` for a session of another machine (#294), whose plugins are
 *  not this machine's. */
export function usePlugins(enabled = true) {
  return useQuery({
    queryKey: ['plugins:all'],
    queryFn: () => unwrap(window.electronAPI.plugins.getAll()),
    enabled,
  });
}

export function useStudioLibrary() {
  return useQuery({
    queryKey: ['studio:all'],
    queryFn: () => unwrap(window.electronAPI.studio.getAll()),
  });
}

export function useBlueprint(name: string | null, projectPath?: string) {
  return useQuery({
    queryKey: ['studio:blueprint', name, projectPath ?? null],
    queryFn: () => unwrap(window.electronAPI.studio.get(name!, projectPath)),
    enabled: name !== null,
  });
}

export function useCreateBlueprint() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: Blueprint) => unwrap(window.electronAPI.studio.create(input)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['studio:all'] }),
  });
}

export function useSaveBlueprint() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      input,
      fileName,
      projectPath,
      expectedSource,
    }: {
      input: Blueprint;
      fileName: string;
      projectPath?: string;
      expectedSource: string;
    }) => unwrap(window.electronAPI.studio.save(input, fileName, projectPath, expectedSource)),
    // Keep the mutation pending until the editor has the source just written.
    // Otherwise clearing its draft briefly exposes the previous query snapshot.
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ['studio:all'] }),
        qc.invalidateQueries({ queryKey: ['studio:blueprint'] }),
      ]),
  });
}

export function useDeleteBlueprint() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      name,
      alsoScript,
      projectPath,
    }: {
      name: string;
      alsoScript?: boolean;
      projectPath?: string;
    }) => unwrap(window.electronAPI.studio.delete(name, alsoScript, projectPath)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['studio:all'] });
      qc.invalidateQueries({ queryKey: ['studio:blueprint'] });
    },
  });
}

export function useWriteNativeWorkflowScript() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      fileName,
      content,
      projectPath,
      expectedSource,
    }: {
      fileName: string;
      content: string;
      projectPath?: string;
      expectedSource: string;
    }) =>
      unwrap(window.electronAPI.studio.writeScript(fileName, content, projectPath, expectedSource)),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ['studio:all'] }),
        qc.invalidateQueries({ queryKey: ['studio:blueprint'] }),
      ]),
  });
}

export function useProjectAgents(realPath: string | null) {
  return useQuery({
    queryKey: ['agents:project', realPath],
    queryFn: () => unwrap(window.electronAPI.agents.getByProject(realPath!)),
    enabled: realPath !== null,
  });
}

export function useCreateSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ input, projectPath }: { input: SkillInput; projectPath?: string }) =>
      unwrap(window.electronAPI.skills.create(input, projectPath)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['skills:global'] });
      qc.invalidateQueries({ queryKey: ['skills:all'] });
    },
  });
}

// Lazily read a supporting file's content (only when a bundle file is opened).
export function useSkillFile(skillPath: string | null, file: SkillFile | null) {
  return useQuery({
    queryKey: ['skills:file', skillPath, file?.relPath],
    queryFn: () => unwrap(window.electronAPI.skills.readFile(skillPath!, file!.relPath)),
    enabled: skillPath !== null && file !== null && file.isText,
  });
}

export function useWriteSkillFile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      skillPath,
      relPath,
      content,
    }: {
      skillPath: string;
      relPath: string;
      content: string;
    }) => unwrap(window.electronAPI.skills.writeFile(skillPath, relPath, content)),
    onSuccess: (_data, { skillPath, relPath }) => {
      qc.invalidateQueries({ queryKey: ['skills:file', skillPath, relPath] });
      qc.invalidateQueries({ queryKey: ['skills:global'] });
      qc.invalidateQueries({ queryKey: ['skills:all'] });
    },
  });
}

// Open a non-text supporting file (image/binary) in the OS default app.
export function useOpenSkillFile() {
  return useMutation({
    mutationFn: ({ skillPath, relPath }: { skillPath: string; relPath: string }) =>
      unwrap(window.electronAPI.skills.openFile(skillPath, relPath)),
  });
}

export function useCreateAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ input, projectPath }: { input: AgentInput; projectPath?: string }) =>
      unwrap(window.electronAPI.agents.create(input, projectPath)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['agents:global'] });
      qc.invalidateQueries({ queryKey: ['agents:project'] });
    },
  });
}

export function useDispatchBackgroundAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      cwd,
      prompt,
      name,
      agent,
      model,
    }: {
      cwd: string;
      prompt: string;
      name?: string;
      agent?: string;
      model?: string;
    }) => unwrap(window.electronAPI.agents.dispatchBg(cwd, prompt, name, agent, model)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['live:sessions'] });
    },
  });
}

export function useDeleteBackgroundAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => unwrap(window.electronAPI.agents.deleteBg(id)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['live:sessions'] }),
  });
}

export function useStopBackgroundAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => unwrap(window.electronAPI.agents.stopBg(id)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['live:sessions'] }),
  });
}

export function useRespawnBackgroundAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => unwrap(window.electronAPI.agents.respawnBg(id)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['live:sessions'] }),
  });
}

export function useAttachBackgroundAgent() {
  return useMutation({
    mutationFn: ({ cwd, id }: { cwd: string; id: string }) =>
      unwrap(window.electronAPI.agents.attachBg(cwd, id)),
  });
}

/**
 * The description derived from the project's CLAUDE.md. That file lives in the
 * source tree, which no watcher covers, so there is no `data:changed` to react
 * to: it is re-read when a project view mounts and then left alone.
 */
/**
 * An image a message links by filesystem path, read through the main process
 * as a `data:` URI (the renderer cannot load `file://` itself, see
 * `electron/modules/local-image.ts`). Cached for the session: the file is a
 * scratchpad artifact and does not change under us — and when it is gone, a
 * miss is an answer, not a retry.
 */
export function useLocalImage(filePath: string | null, root?: string) {
  return useQuery({
    queryKey: ['images:read', filePath, root ?? null],
    queryFn: () => unwrap(window.electronAPI.images.read(filePath!, root)),
    enabled: !!filePath,
    staleTime: Infinity,
    retry: false,
  });
}

/**
 * One directory level of the project tree, for the file explorer. Nothing
 * watches a project's source tree, so freshness is React Query's own: a short
 * stale time, a refetch on focus, and the explorer's refresh button, which
 * invalidates the `files:` prefix.
 */
export function useProjectDir(root: string | null, rel: string, enabled = true) {
  return useQuery({
    queryKey: ['files:dir', root, rel],
    queryFn: () => unwrap(window.electronAPI.files.listDir(root!, rel)),
    enabled: !!root && enabled,
    staleTime: 5_000,
    refetchOnWindowFocus: true,
  });
}

/**
 * One project file as text. `version` is part of the key so a caller that
 * knows the file changed — Mission Control counts the calls of its session
 * that touched the path — gets a fresh read without waiting for staleness.
 */
export function useProjectFileHistory(hash: string, rel: string) {
  return useQuery({
    queryKey: ['files:history', hash, rel],
    queryFn: () => unwrap(window.electronAPI.files.history(hash, rel)),
    staleTime: Infinity,
  });
}

export function useProjectFile(root: string | null, rel: string | null, version = 0) {
  return useQuery({
    queryKey: ['files:text', root, rel, version],
    queryFn: () => unwrap(window.electronAPI.files.readText(root!, rel!)),
    enabled: !!root && !!rel,
    staleTime: 5_000,
    refetchOnWindowFocus: true,
    retry: false,
  });
}

export function useProjectDescription(realPath: string | null) {
  return useQuery({
    queryKey: ['projects:description', realPath],
    queryFn: () => unwrap(window.electronAPI.projects.getDescription(realPath!)),
    enabled: !!realPath,
    staleTime: 5 * 60 * 1000,
  });
}

/**
 * The deletion plan, produced by `claude project purge --dry-run`.
 * `staleTime: 0` and no retry: this is the estimate the user is about to
 * approve, so it must be a fresh read of the disk, never a cached one.
 */
export function useProjectPurgePlan(hash: string | null) {
  return useQuery({
    queryKey: ['projects:purgePlan', hash],
    queryFn: () => unwrap(window.electronAPI.projects.planPurge(hash!)),
    enabled: !!hash,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

export function usePurgeProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (hash: string) => unwrap(window.electronAPI.projects.purge(hash)),
    // The purge clears `~/.claude` of everything about this project: every query
    // that read it has just stopped having an answer. A *refused* purge (the guard
    // in `project-purger.ts` declined to run it) resolves like any other call and
    // deleted nothing — invalidating there would re-read all of `~/.claude` for an
    // operation that never happened.
    onSuccess: result => {
      if (result.status !== 'refused') qc.invalidateQueries();
    },
  });
}

export function useDataChangedRefetch() {
  const qc = useQueryClient();

  useEffect(() => {
    // Coalesce bursts: during a live chat turn the transcript .jsonl is appended
    // continuously, firing many undebounced data:changed events; each would
    // re-run a full synchronous re-read/parse of the entire file (sessions:chat
    // is an active query). A trailing timer collapses a burst into one pass,
    // invalidating the union of the scopes seen during the window.
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pending = new Set<string>();
    const flush = () => {
      timer = null;
      const scopes = pending;
      pending = new Set();
      for (const scope of scopes) {
        for (const key of keysForScope(scope)) {
          qc.invalidateQueries({ queryKey: [key] });
        }
      }
    };
    const unsubscribe = window.electronAPI.onDataChanged(scopes => {
      for (const scope of scopesFromPayload(scopes)) pending.add(scope);
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, 200);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
  }, [qc]);
}

/**
 * Effective Claude Code configuration via the official Agent SDK.
 * Expensive (spawns a one-turn SDK query to read the init message), so it is
 * cached aggressively and intentionally left out of the `data:changed` refetch.
 */
/** `enabled: false` is for a surface drawing a session of another machine
 *  (#294), which this machine's configuration does not describe. */
export function useEffectiveConfig(cwd?: string, enabled = true) {
  return useQuery({
    queryKey: ['config:effective', cwd ?? null],
    queryFn: () => unwrap(window.electronAPI.config.getEffective(cwd)),
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
    enabled,
  });
}
