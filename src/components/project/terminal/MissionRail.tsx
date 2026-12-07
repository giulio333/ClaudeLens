import { CSSProperties, useCallback, useEffect, useMemo, useState, useRef, useId } from 'react';
import {
  useActiveSessions,
  useAllSkills,
  useChatSession,
  useEffectiveConfig,
  useGlobalAgents,
  useMemoryProject,
  useProjectAgents,
  useProjectTasks,
  useProjectTeams,
  usePlugins,
  useSessionList,
  useSessionNotes,
  useSessionSubagents,
} from '../../../hooks/useIPC';
import type { Agent, MemoryTopic, Skill } from '../../../hooks/useIPC';
import type { TeamSummary } from '../../../types';
import { liveLeadSession, teamLabel } from '../teams/utils';
import {
  buildMemoryActivity,
  buildProcessedMessages,
  buildSkillIndex,
  correlateSessionAgents,
  correlateSessionSkills,
  memoryScopeOf,
  skillHasViewableOutput,
  touchedFiles,
  AGENT_TOOLS,
  ToolGroup,
  SessionAgent,
} from '../chat/utils';
import { PromptPlaybookPanel } from '../chat/PromptPlaybook';
import { FilesRailPanel } from '../files/FilesRailPanel';
import { NotesRailPanel } from './NotesRailPanel';
import { PagesRailPanel } from './PagesRailPanel';
import { ToolkitRailPanel } from './ToolkitRailPanel';
import { buildToolkit } from './toolkit';
import { notesBadge, notesTally } from './session-notes';
import { sessionMarks } from '../files/session-marks';
import { contextFiles, shellReadPaths } from '../chat/context-files';
import { FileIcon } from '../chat/fileIcons';
import { buildArtifactActivity } from '../chat/artifact';
import { sessionGitState } from '../chat/git-state';
import { LiveOrb } from '../../LiveOrb';
import { QueryError } from '../../QueryError';
import { fmtCost, fmt } from '../utils';
import { deriveContext } from './context-window';
import {
  buildFileChanges,
  buildMissionFeed,
  buildWebActivity,
  countByKind,
  editStats,
  foldRuns,
  shortAgo,
  webItemNote,
  FEED_KINDS,
} from './mission-feed';
import type { FeedEvent, FeedKind, FileChange } from './mission-feed';
import { ContextPopover, SpendPopover } from './VitalsPopover';
import { MessagesDock } from './MessagesDock';
import { EnvironmentStrip } from './EnvironmentStrip';
import { buildMessageThreads } from './mission-messages';
import type { RemoteTranscript } from '../../remote-origin';

/**
 * The Mission Control rail beside the unified Terminal/Lens view — design "1d ·
 * Feed".
 *
 * The rail used to be a taxonomy: a block per species (TEAMS, AGENTS, SKILLS,
 * MEMORY, CHANGES, TASKS), each with its own eyebrow, each weighing the same.
 * Nothing arrived first, so answering "what needs me right now?" meant reading
 * the whole rail. This version drops the taxonomy for **one chronological
 * stream**: every meaningful unit of the session — a sub-agent, a team, a skill
 * run, a memory topic, a page it read from the web, a touched file, a task — is
 * an event on the same feed,
 * newest first, with anything still running floated to the top and tinted live.
 * The species survive as **filters** over that stream, not as sections, so they
 * no longer compete for the reader's attention; the filter pills double as the
 * counts the eyebrows used to carry.
 *
 * Above the feed sits a single pinned band: a compact vitals line (context %,
 * spend, the session's net diff and file count) over a 2px context fill. The
 * old 52px CONTEXT number and the SPEND/TASKS gauges are gone — in a feed the
 * emphasis belongs to the events. What the gauges spelled out is not lost: the
 * TASKS pill counts `done/total` instead of a bare number, and the two figures
 * on the line **drop a hover card** (`VitalsPopover`) carrying the old block's
 * used/left/total and cache-savings copy plus the composition behind each — the
 * detail belongs to the second level, not to the always-on line. They were
 * native `title` tooltips for one release, which is where the numbers
 * effectively went missing: an unstyled OS rectangle a second late. The git
 * branch is state, not an event, so it holds a slim strip pinned at the bottom
 * (`EnvironmentStrip`); what the project loads — skills, agents, tools, the MCP
 * servers that failed — is a list, and opens as the TOOLKIT panel from the
 * rail's head (`ToolkitRailPanel`).
 *
 * Rows are single click targets, as a feed should be: an agent opens its
 * transcript (falling back to its definition when no transcript exists yet), a
 * team opens the team detail, a skill routes output → definition → tool call, a
 * file, memory topic or web source touched once opens that operation and touched
 * many times expands into its operations, a task expands into its live form /
 * description / dependencies.
 *
 * All of it derives from data the watcher already refreshes (`sessions:chat`,
 * `sessions:subagents`, `tasks:project`, `sessions:project`, `teams:project`),
 * so the rail is live without any dedicated IPC. The event model — timestamps
 * included, which is the hard part for tasks — is pure and unit-tested in
 * `mission-feed.ts`.
 *
 * Note this rail is chrome shared with the Terminal view, not just the Lens, so
 * the two halves of Mission Control read as one surface whichever tab is up.
 */

const RAIL_MIN = 380;
const RAIL_MAX = 560;

/**
 * A clock the feed can read during render.
 *
 * The relative ages in the time gutter ("7m") are the one thing here that goes
 * stale with no file changing, so they can't ride the watcher: a session that
 * stops writing would freeze every row's age at the last event. This ticks on
 * its own, coarsely — a minute-resolution label needs nothing finer, and a
 * per-second interval would re-render the whole rail 60× for the same string.
 */
function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

/* ── presentational atoms ─────────────────────────────────────────────── */

/** +N −N, tabular. */
function DiffNum({ added, removed, size = 10 }: { added: number; removed: number; size?: number }) {
  return (
    <span
      className="font-mono shrink-0"
      style={{
        fontSize: size,
        fontVariantNumeric: 'tabular-nums',
        whiteSpace: 'nowrap',
        display: 'inline-flex',
        gap: 6,
      }}
    >
      <span style={{ color: 'var(--cl-ok)' }}>+{fmt(added)}</span>
      <span style={{ color: 'var(--cl-danger)' }}>−{fmt(removed)}</span>
    </span>
  );
}

/* ── the feed ─────────────────────────────────────────────────────────── */

/** Lucide's `brain`, drawn at badge size in the badge's own white. */
function BrainIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z" />
      <path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z" />
      <path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4" />
      <path d="M17.599 6.5a3 3 0 0 0 .399-1.375" />
      <path d="M6.003 5.125A3 3 0 0 0 6.401 6.5" />
      <path d="M3.477 10.896a4 4 0 0 1 .585-.396" />
      <path d="M19.938 10.5a4 4 0 0 1 .585.396" />
      <path d="M6 18a4 4 0 0 1-1.967-.516" />
      <path d="M19.967 17.484A4 4 0 0 1 18 18" />
    </svg>
  );
}

/** The row's 20px badge: a tinted square carrying a glyph — or, for a file, the
 *  real language logo, which says more than two mono letters ever could. */
function FeedGlyph({ e }: { e: FeedEvent }) {
  return (
    <span
      aria-hidden
      className="font-mono inline-flex items-center justify-center shrink-0"
      style={{
        width: 20,
        height: 20,
        borderRadius: 5,
        background: e.glyphTint,
        color: '#fff',
        font: '700 9px/1 var(--font-mono)',
      }}
    >
      {e.ext !== undefined ? (
        <FileIcon ext={e.ext} />
      ) : e.icon === 'brain' ? (
        <BrainIcon />
      ) : (
        e.glyph
      )}
    </span>
  );
}

/** CHANGES rows only: pencil for an edit, plus for a file `Write` created —
 *  both in the accent that already tints the row's diff numbers, so the verb
 *  reads before the +/− does. */
function ActionGlyph({ kind }: { kind: 'edit' | 'write' | 'delete' }) {
  return (
    <span
      aria-hidden
      className="inline-flex items-center justify-center shrink-0"
      style={{
        width: 13,
        height: 13,
        color: kind === 'delete' ? 'var(--cl-danger)' : 'var(--cl-accent)',
      }}
      title={kind === 'edit' ? 'Edit' : kind === 'delete' ? 'Deleted' : 'Write (created)'}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        width={13}
        height={13}
      >
        {kind === 'edit' ? (
          <>
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
          </>
        ) : kind === 'delete' ? (
          <path d="M5 12h14" />
        ) : (
          <>
            <path d="M12 5v14" />
            <path d="M5 12h14" />
          </>
        )}
      </svg>
    </span>
  );
}

/** One event in the stream: time · badge · title/meta · status. A single click
 *  target — it either opens the event's destination or, when the event bundles
 *  several operations (or a task carries detail), discloses them below. */
function FeedRow({
  e,
  now,
  open,
  onActivate,
}: {
  e: FeedEvent;
  now: number;
  open: boolean;
  onActivate: () => void;
}) {
  return (
    <button
      type="button"
      className={`tmc-row${e.live ? ' tmc-row--live' : ''}`}
      onClick={onActivate}
      title={[e.title, e.meta, e.hint].filter(Boolean).join('\n')}
      style={{
        display: 'grid',
        gridTemplateColumns: '38px 20px minmax(0,1fr) auto',
        alignItems: 'center',
        gap: 9,
        width: '100%',
        textAlign: 'left',
        padding: '6px',
        margin: '0 -6px',
        borderRadius: 6,
        border: 0,
        cursor: 'pointer',
      }}
    >
      <span
        className="font-mono"
        style={{
          fontSize: 10,
          letterSpacing: '0.06em',
          fontVariantNumeric: 'tabular-nums',
          color: e.live ? 'var(--cl-violet-ink)' : 'var(--cl-ink-4)',
        }}
      >
        {shortAgo(e.at, now, e.live)}
      </span>
      <FeedGlyph e={e} />
      <span className="min-w-0">
        <span
          className="flex items-center"
          style={{ gap: 5, font: '500 12.5px/1.3 var(--font-sans)' }}
        >
          {e.actionGlyph && <ActionGlyph kind={e.actionGlyph} />}
          <span
            className="truncate"
            style={{ color: e.danger ? 'var(--cl-danger)' : 'var(--cl-ink)' }}
          >
            {e.title}
            {e.expandable && <span style={{ color: 'var(--cl-ink-4)' }}> {open ? '▾' : '▸'}</span>}
          </span>
        </span>
        {e.meta && (
          <span
            className="font-mono truncate"
            style={{ display: 'block', fontSize: 10, color: 'var(--cl-ink-4)', marginTop: 2 }}
          >
            {e.meta}
          </span>
        )}
      </span>
      {e.rightDiff ? (
        <DiffNum added={e.rightDiff.added} removed={e.rightDiff.removed} />
      ) : (
        <span
          className="font-mono shrink-0 flex items-center"
          style={{
            gap: 6,
            fontSize: 9,
            fontWeight: 600,
            letterSpacing: '0.08em',
            whiteSpace: 'nowrap',
            fontVariantNumeric: 'tabular-nums',
            color: e.rightTint,
          }}
        >
          {/* A sub-agent at work: the orb says it is running now, beside the
              WORKING it already printed. Its own calls are not this session's
              to see, so the orb claims only that. */}
          {e.kind === 'AGENTS' && e.live && <LiveOrb tone="violet" state="working" />}
          {e.right}
        </span>
      )}
    </button>
  );
}

/** Disclosure under a bundled row: one line per operation, newest first. */
function FeedOperations({
  items,
  onOpenTool,
}: {
  items: ToolGroup[];
  onOpenTool: (g: ToolGroup) => void;
}) {
  return (
    <>
      {[...items].reverse().map((g, i) => {
        const stats = editStats(g);
        // Two calls of one web source share the tool name and differ only in what
        // they asked for — so the ask is what the line has to carry.
        const note = webItemNote(g);
        return (
          <button
            key={g.use.id || i}
            type="button"
            className="tmc-row w-full text-left flex items-center gap-2"
            onClick={() => onOpenTool(g)}
            title={note || undefined}
            style={{ padding: '3px 6px 3px 73px', margin: '0 -6px', fontSize: 11 }}
          >
            <span className="shrink-0" style={{ color: 'var(--cl-ink-3)' }}>
              {g.use.name}
            </span>
            {note && (
              <span className="truncate" style={{ fontSize: 10.5, color: 'var(--cl-ink-4)' }}>
                {note}
              </span>
            )}
            {g.result?.isError && (
              <span className="font-mono" style={{ fontSize: 10, color: 'var(--cl-danger)' }}>
                ERROR
              </span>
            )}
            {stats && (
              <span className="ml-auto">
                <DiffNum added={stats.added} removed={stats.removed} />
              </span>
            )}
          </button>
        );
      })}
    </>
  );
}

/** Disclosure under a task row — the detail the dedicated Tasks page shows. */
function TaskDetail({ event }: { event: Extract<FeedEvent['source'], { kind: 'task' }> }) {
  const t = event.task;
  const liveForm = t.status === 'in_progress' ? t.activeForm?.trim() : '';
  return (
    <div
      style={{
        padding: '4px 6px 8px 73px',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      {liveForm && (
        <span style={{ fontSize: 11.5, lineHeight: 1.45, color: 'var(--cl-ok)', fontWeight: 600 }}>
          ⟳ {liveForm}…
        </span>
      )}
      {t.description?.trim() && (
        <span style={{ fontSize: 11.5, lineHeight: 1.5, color: 'var(--cl-ink-2)' }}>
          {t.description}
        </span>
      )}
      {(t.blockedBy.length > 0 || t.blocks.length > 0) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {t.blockedBy.length > 0 && (
            <span className="font-mono" style={{ fontSize: 10, color: 'var(--cl-ink-4)' }}>
              <span style={{ color: 'var(--cl-danger)', letterSpacing: '0.06em' }}>BLOCKED BY</span>{' '}
              {t.blockedBy.map(id => `#${id}`).join(' ')}
            </span>
          )}
          {t.blocks.length > 0 && (
            <span className="font-mono" style={{ fontSize: 10, color: 'var(--cl-ink-4)' }}>
              <span style={{ letterSpacing: '0.06em' }}>BLOCKS</span>{' '}
              {t.blocks.map(id => `#${id}`).join(' ')}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/* ── the rail ─────────────────────────────────────────────────────────── */

export function MissionRail({
  hash,
  sessionId,
  realPath,
  width,
  onWidthChange,
  onOpenTool,
  onOpenChange,
  onOpenAgent,
  onOpenSkillDef,
  onOpenAgentDef,
  onOpenTeam,
  onLocateMessage,
  onOpenExchange,
  onUsePrompt,
  usePromptHint = 'Open Terminal and add to its input without sending',
  usePromptDisabled = false,
  onOpenFile,
  onOpenMemory,
  openFile,
  showVitals = true,
  sdkStatus,
  remote,
}: {
  hash: string;
  /** Null until the CLI registers itself in `~/.claude/sessions/` (a few seconds). */
  sessionId: string | null;
  realPath: string;
  width: number;
  onWidthChange: (w: number) => void;
  /** Detail views need width: the parent opens them as a wide overlay. */
  onOpenTool: (group: ToolGroup) => void;
  /** A CHANGES row opens the file's change — its diffs, the way the chat
   *  draws them — rather than the tool call that happened to make it last. */
  onOpenChange: (change: FileChange) => void;
  onOpenAgent: (agent: SessionAgent) => void;
  /** Deep-link a skill row to its definition (read-only overlay in the parent). */
  onOpenSkillDef: (skill: Skill) => void;
  /** Deep-link an agent row to its definition — the fallback destination when
   *  the sub-agent has no transcript on disk yet. */
  onOpenAgentDef: (agent: Agent) => void;
  /** Open a team's detail (the existing TeamDetailView, hosted in the parent's overlay). */
  onOpenTeam: (teamName: string) => void;
  /** Scroll the reading column to the turn holding a message. A QUESTIONS row
   *  lands here rather than in an overlay: the ask, its options and the answer
   *  that was picked are already drawn in the transcript, and a generic tool
   *  panel would show less. By uuid, never by turn number: the column numbers
   *  its turns over another list (branch markers, the SDK chat's stream). */
  onLocateMessage: (uuid: string) => void;
  /** Open the exchange a conversation in the messages dock belongs to (#280)
   *  — this session and the other one, both sides in order. A thread with no
   *  id to join on (an agent inside this session) locates its latest turn
   *  instead. */
  onOpenExchange?: (msgId: string) => void;
  onUsePrompt: (text: string) => Promise<void>;
  usePromptHint?: string;
  /** The prompt cannot take text now (the SDK chat mid-turn, or locked by a
   *  terminal): the Notes and Playbook buttons that would add it are off. */
  usePromptDisabled?: boolean;
  /** Open a project file (path relative to `realPath`) in the frame's wide
   *  overlay. Unset — a remote pane — the files panel is not offered: the
   *  host's folder is often the same path as a local one. */
  onOpenFile?: (rel: string) => void;
  /** Open a memory topic on the Files page; `fallback` is its last operation,
   *  for when the topic is no longer there. Ignored for a remote pane. */
  onOpenMemory?: (path: string, fallback?: ToolGroup) => void;
  /** The file the overlay shows, so the panel marks where it was opened. */
  openFile?: string | null;
  /** Whether this rail carries the vitals line — context %, spend, and the
   *  session's diff.
   *
   *  It doesn't, in the Lens: there the floating control pill sits under the
   *  transcript with all three, so printing them here too would put the same
   *  number on screen twice a few hundred pixels apart — which is exactly why
   *  the terminal's own TopBar stopped printing the spend. The Terminal tab
   *  has no pill, so there the line stays and this rail remains the only place
   *  any of the three is stated. */
  showVitals?: boolean;
  /** The SDK chat's own status: its session is not in the CLI registry. Unset,
   *  the registry says. */
  sdkStatus?: 'busy' | 'waiting' | 'idle';
  /** A session read from another machine (#294): the transcript, the status
   *  and the spend come from here, and nothing about the project is read on
   *  this machine — tasks, teams, memory, sub-agents, definitions, the
   *  configuration strip — nor is the local playbook offered. Unset, nothing
   *  changes. */
  remote?: RemoteTranscript;
}) {
  // One panel at a time takes the rail's body: the Playbook, the project's
  // files, the session's notes, the pages it published or the project's
  // toolkit. The feed under it stays mounted, hidden, so its filters and scroll
  // are where the reader left them.
  const [panel, setPanel] = useState<'playbook' | 'files' | 'notes' | 'pages' | 'toolkit' | null>(
    null
  );
  const playbookOpen = panel === 'playbook';
  const filesOpen = panel === 'files';
  // The notes belong to the session: none until the CLI has registered it.
  // A remote rail has no input to hand a line to, so it has no notes either.
  const notesOpen = panel === 'notes' && !!sessionId && !remote;
  const notesTrigger = useRef<HTMLButtonElement>(null);
  const notesId = useId();
  const notes = useSessionNotes(remote ? null : sessionId);
  const badge = notesBadge(notesTally(notes.data));
  function closeNotes(restoreFocus = true) {
    setPanel(null);
    if (restoreFocus) notesTrigger.current?.focus();
  }
  const playbookTrigger = useRef<HTMLButtonElement>(null);
  const playbookId = useId();
  const filesTrigger = useRef<HTMLButtonElement>(null);
  const filesId = useId();
  function closeFiles(restoreFocus = true) {
    setPanel(null);
    if (restoreFocus) filesTrigger.current?.focus();
  }
  const pagesTrigger = useRef<HTMLButtonElement>(null);
  const pagesId = useId();
  function closePages(restoreFocus = true) {
    setPanel(null);
    if (restoreFocus) pagesTrigger.current?.focus();
  }
  const toolkitTrigger = useRef<HTMLButtonElement>(null);
  const toolkitId = useId();
  function closeToolkit(restoreFocus = true) {
    setPanel(null);
    if (restoreFocus) toolkitTrigger.current?.focus();
  }
  function closePlaybook(restoreFocus = true) {
    setPanel(null);
    if (restoreFocus) playbookTrigger.current?.focus();
  }
  const filename = sessionId ? `${sessionId}.jsonl` : null;
  // What is read on this machine: nothing, for a remote session.
  const localFilename = remote ? null : filename;
  const localHash = remote ? null : hash;
  const localPath = remote ? null : realPath;
  const chat = useChatSession(hash, localFilename);
  const messages = remote ? remote.messages : chat.data;
  const isError = !remote && chat.isError;
  const { error, refetch } = chat;
  const { data: subagentMetas } = useSessionSubagents(hash, localFilename);
  const { data: taskGroups } = useProjectTasks(localHash);
  const { data: sessionList } = useSessionList(localHash);
  // The raw `model` setting (e.g. `opus[1m]`) carries the 1M-context marker the
  // transcript's resolved id drops — used only to size the CONTEXT fill.
  const { data: effectiveConfig } = useEffectiveConfig(realPath, !remote);
  const rawModel =
    typeof effectiveConfig?.effective?.model === 'string'
      ? (effectiveConfig.effective.model as string)
      : undefined;
  // The SDK init handshake (zero token cost) — what the TOOLKIT panel lists.
  // This machine's setup says nothing about a session on another one.
  const init = remote ? null : (effectiveConfig?.init ?? null);
  // The skills registry — lets a typed `/foo` skill be recognised by a name match
  // even when its post-command expansion marker isn't visible (same source the
  // Lens footer dock uses, so the rail and the dock stay in agreement).
  const { data: allSkills } = useAllSkills(localPath);
  // Plugins resolve namespaced agentic skills (`document-skills:pdf`) to their
  // definition; the agent registries resolve a sub-agent's `subagent_type` to its
  // definition so a row with no transcript can still reach the agent config.
  const pluginsQuery = usePlugins(!remote);
  const plugins = remote ? undefined : pluginsQuery.data;
  const globalAgentsQuery = useGlobalAgents(!remote);
  const globalAgents = remote ? undefined : globalAgentsQuery.data;
  const { data: projectAgents } = useProjectAgents(localPath);
  const agentDefOf = useMemo(() => {
    const byName = new Map<string, Agent>();
    for (const a of globalAgents ?? []) byName.set(a.name, a);
    for (const a of projectAgents ?? []) byName.set(a.name, a);
    return (subagentType: string) => byName.get(subagentType);
  }, [globalAgents, projectAgents]);

  // Live activity of *this* CLI session, from the registry (busy/idle/waiting) —
  // the one signal that updates in real time. The persisted transcript records a
  // sub-agent only once it has finished (dispatch + result share one flush), so
  // it can't say "working now"; the parent session's status can.
  const { data: activeSessions } = useActiveSessions();
  const liveStatus = useMemo(
    () =>
      remote
        ? (remote.status ?? undefined)
        : (sdkStatus ?? activeSessions?.find(s => s.sessionId === sessionId)?.status),
    [remote, activeSessions, sessionId, sdkStatus]
  );

  // Agent teams — scoped to the focused session (a team is launched inside one
  // session: the lead *is* the session). Matching spans every rotated lead
  // sessionId; the stale-prone config lead id is only a secondary signal, never
  // the sole anchor.
  const { data: teams } = useProjectTeams(localHash);
  const teamRows = useMemo(() => {
    if (!sessionId) return [];
    return (teams ?? [])
      .filter(
        team => team.sessionIds.includes(sessionId) || team.leadSessionIdFromConfig === sessionId
      )
      .map((team: TeamSummary) => ({
        team,
        title: teamLabel(
          team,
          sessionList?.find(s => s.filename === team.filename)
        ),
        live: !!liveLeadSession(team, activeSessions ?? []),
      }));
  }, [teams, activeSessions, sessionList, sessionId]);

  const [filter, setFilter] = useState<FeedKind | 'ALL'>('ALL');
  /** Which vitals figure is showing its hover card (one at a time). */
  const [vital, setVital] = useState<'ctx' | 'spend' | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggleExpanded = useCallback((id: string) => {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const onResizeStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const handle = e.currentTarget;
      handle.setPointerCapture(e.pointerId);
      const onMove = (ev: PointerEvent) => {
        onWidthChange(
          Math.min(RAIL_MAX, Math.max(RAIL_MIN, Math.round(window.innerWidth - ev.clientX)))
        );
      };
      const onUp = () => {
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onUp);
      };
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp);
    },
    [onWidthChange]
  );

  const processed = useMemo(() => (messages ? buildProcessedMessages(messages) : []), [messages]);
  // A turn number is a position in this rail's read; the column is told the
  // turn's message instead, which it finds in its own list.
  const locateTurn = useCallback(
    (turnN: number) => {
      const uuid = processed[turnN - 1]?.msg.uuid;
      if (uuid) onLocateMessage(uuid);
    },
    [onLocateMessage, processed]
  );
  const agents = useMemo(
    () => correlateSessionAgents(processed, subagentMetas ?? []),
    [processed, subagentMetas]
  );
  // SKILLS — the same correlation the Lens footer dock uses, so the rail and the
  // dock never disagree. Catches agentic `Skill` tool_uses and slash-command
  // skills; the latter are matched by the post-command skill-expansion marker OR
  // a name hit against the skills registry.
  const skills = useMemo(
    () => correlateSessionSkills(processed, allSkills ?? [], plugins ?? []),
    [processed, allSkills, plugins]
  );
  const ownTools = useMemo(
    () => processed.flatMap(p => p.toolGroups).filter(g => !AGENT_TOOLS.has(g.use.name)),
    [processed]
  );
  // FILES — what this session read, edited or created, marked on the tree. The
  // shell reads come from the Lens rail's reader: most reads are `sed`/`cat`.
  const fileMarks = useMemo(
    () =>
      sessionMarks(
        touchedFiles(ownTools),
        realPath,
        contextFiles(processed, realPath).flatMap(f =>
          f.reads.some(r => r.via === 'shell') ? [f.path] : []
        )
      ),
    [ownTools, processed, realPath]
  );
  // MEMORY — an `Edit` of a topic carries no frontmatter, so the on-disk index
  // supplies the name and description; the query is already mounted by the
  // memory views and the watcher keeps it fresh.
  const { data: memory } = useMemoryProject(localHash);
  const memoryLookup = useMemo(() => {
    const byFilename = new Map<string, MemoryTopic>();
    for (const t of memory?.index ?? []) byFilename.set(t.filename, t);
    for (const t of memory?.projectLevelIndex ?? []) byFilename.set(t.filename, t);
    return (path: string) => byFilename.get(path.replace(/\\/g, '/').split('/').pop() ?? path);
  }, [memory]);
  const memoryActivity = useMemo(
    () => buildMemoryActivity(ownTools, memoryLookup, g => shellReadPaths(g, realPath)),
    [ownTools, memoryLookup, realPath]
  );
  // WEB — pages fetched and searches run, one row per source. Nothing else in
  // the rail could see them: a research session's sources used to leave no trace
  // at all, and a fetch that only got a redirect left even less.
  const web = useMemo(() => buildWebActivity(ownTools), [ownTools]);
  // What the session published with the `Artifact` tool, one entry per page
  // however many times it was republished. Not a feed species: a published
  // page outlives the session that made it, so it has its own panel.
  const artifacts = useMemo(() => buildArtifactActivity(ownTools), [ownTools]);
  // A session that published nothing has no Pages icon, so no panel either.
  const pagesOpen = panel === 'pages' && artifacts.length > 0;
  // TOOLKIT — what the handshake says the project loads, against what this
  // session called. No handshake (still on its way, an untrusted folder, a
  // remote pane), no icon and no panel.
  const toolkit = useMemo(
    () =>
      init
        ? buildToolkit(
            init,
            skills.map(s => s.name),
            agents.map(a => a.subagentType)
          )
        : null,
    [init, skills, agents]
  );
  const toolkitOpen = panel === 'toolkit' && toolkit !== null;
  const skillDef = useMemo(() => buildSkillIndex(allSkills, plugins), [allSkills, plugins]);
  // The panel actually on screen: a Pages panel left open on a session with no
  // pages would hide the feed behind nothing, and so would a Toolkit panel
  // whose handshake is gone.
  const shownPanel =
    (panel === 'pages' && !pagesOpen) || (panel === 'toolkit' && !toolkitOpen) ? null : panel;
  // CHANGES excludes the memory files: they are a topic each, not a diff, and
  // reporting them twice would double-count the session's line totals. By path,
  // not by call: one shell command can rewrite a memory and a project file, and
  // only the first belongs to MEMORY. A deleted topic stays, since MEMORY has no
  // word for it and CHANGES says DELETED.
  const allChanges = useMemo(() => buildFileChanges(ownTools), [ownTools]);
  const changes = useMemo(
    () => allChanges.filter(c => c.deleted || !memoryScopeOf(c.path)),
    [allChanges]
  );
  // A memory's own edits still open as a change — the diff on paper, the page a
  // CHANGES row opens — rather than as the tool call's editor window.
  const memoryChanges = useMemo(
    () => new Map(allChanges.filter(c => memoryScopeOf(c.path)).map(c => [c.path, c])),
    [allChanges]
  );
  const totals = useMemo(
    () =>
      changes.reduce(
        (acc, c) => ({ added: acc.added + c.added, removed: acc.removed + c.removed }),
        { added: 0, removed: 0 }
      ),
    [changes]
  );
  const tasks = useMemo(
    () => taskGroups?.find(g => g.sessionId === sessionId)?.tasks ?? [],
    [taskGroups, sessionId]
  );
  const summary = useMemo(
    () =>
      remote ? (remote.summary ?? undefined) : sessionList?.find(s => s.filename === filename),
    [remote, sessionList, filename]
  );

  const ctx = useMemo(() => deriveContext(messages, rawModel), [messages, rawModel]);

  // One `now` per render: every relative label in the feed reads the same clock,
  // so two rows a millisecond apart can't disagree about what "5m" means.
  const now = useNow();
  const feed = useMemo(
    () =>
      buildMissionFeed({
        processed,
        ownTools,
        agents,
        skills,
        memory: memoryActivity,
        web,
        changes,
        tasks,
        teams: teamRows,
        realPath,
        now,
      }),
    [
      processed,
      ownTools,
      agents,
      skills,
      memoryActivity,
      web,
      changes,
      tasks,
      teamRows,
      realPath,
      now,
    ]
  );
  const counts = useMemo(() => countByKind(feed), [feed]);
  // The conversations of the session — kept out of the feed and pinned under
  // it as their own dock (see `MessagesDock`).
  const threads = useMemo(() => buildMessageThreads(processed), [processed]);
  const git = useMemo(() => sessionGitState(messages), [messages]);
  const visible = useMemo(
    () => (filter === 'ALL' ? foldRuns(feed) : feed.filter(e => e.kind === filter)),
    [feed, filter]
  );

  const doneTasks = tasks.filter(t => t.status === 'completed').length;
  const pct = ctx?.pct ?? 0;
  const ctxDanger = !!ctx && pct >= 90;
  // A figure that has not moved off zero keeps its place but drops to meta ink.
  const spent = !!summary && summary.estimatedCost > 0;

  // The filter pills: only species the session actually produced.
  const filters = useMemo(() => {
    const kinds = FEED_KINDS.filter(k => counts[k] > 0);
    return [
      { key: 'ALL' as const, label: 'ALL', n: String(feed.length) },
      ...kinds.map(k => ({
        key: k,
        label: k,
        // TASKS carries the ratio the old gauge used to show — a bare count
        // would say how many tasks exist and never how far they got.
        n: k === 'TASKS' ? `${doneTasks}/${counts.TASKS}` : String(counts[k]),
      })),
    ];
  }, [counts, feed.length, doneTasks]);

  const empty = feed.length === 0;

  // Nastro: flat paper, no accent wash. The rail takes a hairline on the left
  // for its own edge against the workspace.
  const railWrap: CSSProperties = {
    width,
    flexShrink: 0,
    position: 'relative',
    background: 'var(--cl-paper)',
    borderLeft: '1px solid var(--cl-line)',
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
  };

  /** Route a row's single click: disclosure when the event bundles more than one
   *  operation, otherwise the event's destination. Every branch degrades to a
   *  no-op rather than opening the wrong thing. */
  const activate = (e: FeedEvent) => {
    // A memory row opens the topic itself, on the Files page, whatever its
    // operations, and folds or unfolds them like any row. A run of memory rows
    // ("2 memories written") is only a disclosure: it names no topic.
    if (e.source.kind === 'memory' && !e.run && onOpenMemory && !remote) {
      onOpenMemory(e.source.touch.path, e.items[e.items.length - 1]);
      if (e.expandable) toggleExpanded(e.id);
      return;
    }
    if (e.expandable) {
      toggleExpanded(e.id);
      return;
    }
    const s = e.source;
    if (s.kind === 'agent') {
      if (s.agent.agentId) onOpenAgent(s.agent);
      else {
        const def = agentDefOf(s.agent.subagentType);
        if (def) onOpenAgentDef(def);
      }
    } else if (s.kind === 'team') {
      onOpenTeam(s.team.teamName);
    } else if (s.kind === 'skill') {
      // Priority: this run's produced artifact > the static definition > the
      // bare launch tool call (last resort, only when nothing better resolves).
      if (skillHasViewableOutput(s.skill.group)) onOpenTool(s.skill.group!);
      else if (s.skill.skill) onOpenSkillDef(s.skill.skill);
      else if (s.skill.group) onOpenTool(s.skill.group);
    } else if (s.kind === 'question') {
      locateTurn(s.turnN);
    } else if (s.kind === 'change') {
      onOpenChange(s.change);
    } else if (s.kind === 'memory' || s.kind === 'web') {
      if (e.items.length > 0) onOpenTool(e.items[e.items.length - 1]);
    }
    // A task with no detail has nothing to open — its row is already the fact.
  };

  return (
    <aside aria-label="Mission Control" style={railWrap}>
      {/* drag-to-resize handle on the left edge */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize panel"
        onPointerDown={onResizeStart}
        className="absolute top-0 h-full"
        style={{ left: -3, width: 7, cursor: 'col-resize', zIndex: 10 }}
      />

      {/* pinned band: identity + vitals. The live-status dot reflects THIS
          session's registry status (the only real-time "is it working now"
          signal): busy → violet working pulse, waiting → terracotta, idle →
          green, offline → grey. */}
      <div className="shrink-0" style={{ padding: '15px 20px 12px', position: 'relative' }}>
        <div className="flex items-center" style={{ gap: 8 }}>
          <span
            aria-hidden
            className={
              liveStatus === 'busy' ? 'cl-run-dot' : liveStatus ? 'cl-live-dot' : undefined
            }
            title={
              liveStatus === 'busy'
                ? 'Session is working'
                : liveStatus === 'waiting'
                  ? 'Session is waiting for you'
                  : liveStatus
                    ? 'Session is idle'
                    : 'Session is not running'
            }
            style={(() => {
              const c =
                liveStatus === 'busy'
                  ? 'var(--cl-violet)'
                  : liveStatus === 'waiting'
                    ? 'var(--cl-accent)'
                    : liveStatus
                      ? 'var(--cl-ok)'
                      : 'var(--cl-ink-4)';
              return {
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: c,
                // the design's glowing status LED — unlit when the session is offline
                boxShadow: liveStatus ? `0 0 8px ${c}` : undefined,
              };
            })()}
          />
          <span
            className="font-mono"
            style={{
              fontSize: 10.5,
              fontWeight: 700,
              letterSpacing: '0.14em',
              color: 'var(--cl-ink)',
            }}
          >
            {/* The open panel names the rail: with the files on screen this is
                the files panel or the Playbook, not Mission Control with a second
                title under it. */}
            {filesOpen
              ? 'FILES'
              : pagesOpen
                ? 'PAGES'
                : toolkitOpen
                  ? 'TOOLKIT'
                  : playbookOpen
                    ? 'PLAYBOOK'
                    : notesOpen
                      ? 'NOTES'
                      : 'MISSION CONTROL'}
          </span>
          <span style={{ flex: 1 }} />
          {/* First in the row, so the icons after it never move when it appears. */}
          {artifacts.length > 0 && (
            <button
              ref={pagesTrigger}
              type="button"
              className="cl-playbook-rail-trigger cl-pages-trigger"
              aria-label={pagesOpen ? 'Pages' : `Pages — ${artifacts.length} published`}
              title="Pages published in this session"
              aria-expanded={pagesOpen}
              aria-controls={pagesOpen ? pagesId : undefined}
              onClick={() => (pagesOpen ? closePages() : setPanel('pages'))}
            >
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M3 9h18" />
                <path d="M10 16l5-5M11 11h4v4" />
              </svg>
              {!pagesOpen && (
                <span className="cl-pages-badge" aria-hidden>
                  {artifacts.length}
                </span>
              )}
            </button>
          )}
          {/* Conditional like Pages — it waits for the handshake — so it sits
              beside it, left of the icons that are always there. */}
          {toolkit && (
            <button
              ref={toolkitTrigger}
              type="button"
              className="cl-playbook-rail-trigger cl-toolkit-trigger"
              aria-label={
                toolkit.mcpFailedCount > 0 && !toolkitOpen
                  ? `Toolkit — ${toolkit.mcpFailedCount} MCP ${toolkit.mcpFailedCount === 1 ? 'server' : 'servers'} failed to connect`
                  : 'Toolkit'
              }
              title="Skills, agents and tools this project loads"
              aria-expanded={toolkitOpen}
              aria-controls={toolkitOpen ? toolkitId : undefined}
              onClick={() => (toolkitOpen ? closeToolkit() : setPanel('toolkit'))}
            >
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="4" y="4" width="7" height="7" rx="1.5" />
                <rect x="13" y="4" width="7" height="7" rx="1.5" />
                <rect x="4" y="13" width="7" height="7" rx="1.5" />
                <rect x="13" y="13" width="7" height="7" rx="1.5" />
              </svg>
              {toolkit.mcpFailedCount > 0 && !toolkitOpen && (
                <span className="cl-toolkit-alert" aria-hidden />
              )}
            </button>
          )}
          {!remote && onOpenFile && (
            <button
              ref={filesTrigger}
              type="button"
              className="cl-playbook-rail-trigger"
              aria-label="Files"
              title="Project files"
              aria-expanded={filesOpen}
              aria-controls={filesOpen ? filesId : undefined}
              onClick={() => (filesOpen ? closeFiles() : setPanel('files'))}
            >
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2.2h8.4A1.5 1.5 0 0 1 21 8.7v9.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5Z" />
              </svg>
            </button>
          )}
          {!remote && (
            <button
              ref={playbookTrigger}
              type="button"
              className="cl-playbook-rail-trigger"
              aria-label="Playbook"
              title="Prompt Playbook"
              aria-expanded={playbookOpen}
              aria-controls={playbookOpen ? playbookId : undefined}
              onClick={() => (playbookOpen ? closePlaybook() : setPanel('playbook'))}
            >
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 5.5C9 3.5 5.5 3.5 2 5v15c3.5-1.5 7-1.5 10 .5 3-2 6.5-2 10-.5V5c-3.5-1.5-7-1.5-10 .5Z" />
                <path d="M12 5.5v15" />
              </svg>
            </button>
          )}
          {sessionId && !remote && (
            <button
              ref={notesTrigger}
              type="button"
              className="cl-playbook-rail-trigger cl-notes-trigger"
              aria-label={badge && !notesOpen ? `Notes — ${badge.title}` : 'Notes'}
              title={badge && !notesOpen ? `Session notes · ${badge.title}` : 'Session notes'}
              aria-expanded={notesOpen}
              aria-controls={notesOpen ? notesId : undefined}
              onClick={() => (notesOpen ? closeNotes() : setPanel('notes'))}
            >
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M5 4h10l4 4v12H5z" />
                <path d="M8 11h8M8 15h6" />
              </svg>
              {/* What the notes hold, while they are out of sight. */}
              {badge && !notesOpen && (
                <span className="cl-notes-badge" data-kind={badge.kind} aria-hidden>
                  {badge.kind === 'progress' ? badge.label : badge.kind === 'done' ? '✓' : ''}
                </span>
              )}
            </button>
          )}
        </div>

        {/* vitals — what the CONTEXT number and the SPEND/TASKS gauges used to
            say, folded into one line so the events keep the emphasis. The two
            headline figures are hover targets: the detail the old blocks
            printed permanently now drops as a card below the band. Focusable,
            so the cards are reachable without a pointer.

            The whole line belongs to the Terminal tab (`showVitals`). In the
            Lens all three facts — context, spend, and what the session did to
            the working tree — are in the floating control pill, next to the
            transcript they describe; printing them here as well would put the
            same number on screen twice a few hundred pixels apart, which is
            exactly why the terminal's TopBar stopped printing the spend. */}
        {showVitals && !shownPanel && (
          <div
            className="font-mono flex items-baseline"
            style={{ gap: 9, marginTop: 14, fontVariantNumeric: 'tabular-nums' }}
          >
            <span
              className="cl-vitals-trigger flex items-baseline"
              style={{ gap: 9 }}
              tabIndex={0}
              aria-label="Context window detail"
              onMouseEnter={() => setVital('ctx')}
              onMouseLeave={() => setVital(null)}
              onFocus={() => setVital('ctx')}
              onBlur={() => setVital(null)}
            >
              <span
                style={{
                  font: `${ctx ? 700 : 400} 21px/1 var(--font-sans)`,
                  letterSpacing: '-0.03em',
                  color: ctxDanger ? 'var(--cl-danger)' : ctx ? 'var(--cl-ink)' : 'var(--cl-ink-4)',
                }}
              >
                {ctx ? pct : '—'}
                {ctx && <span style={{ fontSize: 11, color: 'var(--cl-ink-3)' }}>%</span>}
              </span>
              <span style={{ fontSize: 10, color: 'var(--cl-ink-4)' }}>ctx</span>
            </span>
            <span style={{ fontSize: 10, color: 'var(--cl-line)' }}>·</span>
            <span
              className="cl-vitals-trigger"
              tabIndex={0}
              aria-label="Session spend detail"
              onMouseEnter={() => setVital('spend')}
              onMouseLeave={() => setVital(null)}
              onFocus={() => setVital('spend')}
              onBlur={() => setVital(null)}
              style={{
                font: `${spent ? 700 : 400} 15px/1 var(--font-sans)`,
                color: spent ? 'var(--cl-accent-ink)' : 'var(--cl-ink-4)',
              }}
            >
              {summary ? fmtCost(summary.estimatedCost) : '—'}
            </span>
            <span style={{ flex: 1 }} />
            {/* Zero is not a reading: `+0 −0 0 files` in green and red said
                three times that nothing happened, in the band's loudest hues. */}
            {changes.length === 0 ? (
              <span style={{ fontSize: 10, color: 'var(--cl-ink-4)' }}>no changes</span>
            ) : (
              <>
                <span
                  style={{
                    fontSize: 10,
                    color: totals.added > 0 ? 'var(--cl-ok)' : 'var(--cl-ink-4)',
                  }}
                >
                  +{fmt(totals.added)}
                </span>
                <span
                  style={{
                    fontSize: 10,
                    color: totals.removed > 0 ? 'var(--cl-danger)' : 'var(--cl-ink-4)',
                  }}
                >
                  −{fmt(totals.removed)}
                </span>
                <span style={{ fontSize: 10, color: 'var(--cl-ink-4)' }}>
                  {changes.length} {changes.length === 1 ? 'file' : 'files'}
                </span>
              </>
            )}
          </div>
        )}

        {showVitals && !shownPanel && vital === 'ctx' && <ContextPopover ctx={ctx} />}
        {showVitals && !shownPanel && vital === 'spend' && <SpendPopover summary={summary} />}
      </div>

      {/* The context fill, edge to edge — a 2px rule that doubles as a gauge.
          It is the context figure's gauge, so it leaves with the figure: what
          stays behind is the plain hairline the band needs to end on, not a
          two-pixel bar that would still look like a reading of something. */}
      {showVitals && !shownPanel ? (
        <div className="shrink-0" style={{ height: 2, background: 'var(--cl-line-soft)' }}>
          <div
            style={{
              width: `${pct}%`,
              height: '100%',
              transition: 'width 0.4s ease',
              background: ctxDanger
                ? 'var(--cl-danger)'
                : 'linear-gradient(90deg, color-mix(in oklch, var(--cl-accent) 70%, white), var(--cl-accent))',
            }}
          />
        </div>
      ) : (
        <div className="shrink-0" style={{ height: 1, background: 'var(--cl-line-soft)' }} />
      )}

      {filesOpen && onOpenFile && (
        <FilesRailPanel
          id={filesId}
          root={realPath}
          marks={fileMarks}
          openFile={openFile ?? null}
          onOpen={onOpenFile}
          onClose={closeFiles}
        />
      )}
      {pagesOpen && <PagesRailPanel id={pagesId} pages={artifacts} onClose={closePages} />}
      {toolkitOpen && toolkit && (
        <ToolkitRailPanel
          id={toolkitId}
          toolkit={toolkit}
          skillDef={skillDef}
          agentDef={agentDefOf}
          onOpenSkillDef={onOpenSkillDef}
          onOpenAgentDef={onOpenAgentDef}
          onClose={closeToolkit}
        />
      )}
      {notesOpen && (
        <NotesRailPanel
          key={sessionId}
          id={notesId}
          sessionId={sessionId}
          onClose={closeNotes}
          onUse={onUsePrompt}
          useHint={usePromptHint}
          useDisabled={usePromptDisabled}
        />
      )}
      {playbookOpen && (
        <PromptPlaybookPanel
          key={hash}
          id={playbookId}
          projectHash={hash}
          trigger={playbookTrigger}
          onClose={closePlaybook}
          onUse={onUsePrompt}
          railTitled
          useHint={usePromptHint}
          useDisabled={usePromptDisabled}
        />
      )}
      <div
        style={{
          display: shownPanel ? 'none' : 'flex',
          flexDirection: 'column',
          flex: 1,
          minHeight: 0,
        }}
      >
        {/* filters — the sections, demoted from headings to a choice */}
        <div
          className="shrink-0 flex flex-wrap items-center"
          style={{ gap: 6, padding: '13px 20px 12px', borderBottom: '1px solid var(--cl-line)' }}
        >
          {filters.map(f => {
            const active = filter === f.key;
            return (
              <button
                key={f.key}
                type="button"
                onClick={() => setFilter(f.key)}
                aria-pressed={active}
                className="font-mono transition-colors"
                style={{
                  padding: '5px 10px',
                  borderRadius: 999,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  fontSize: 10,
                  fontWeight: 600,
                  letterSpacing: '0.06em',
                  // The active filter is an accent veil, as on the tag filters:
                  // solid ink made the choice of an empty filter the heaviest
                  // thing in the rail.
                  border: `1px solid ${
                    active
                      ? 'color-mix(in oklch, var(--cl-accent) 35%, transparent)'
                      : 'var(--cl-line)'
                  }`,
                  background: active
                    ? 'color-mix(in oklch, var(--cl-accent) 14%, transparent)'
                    : 'transparent',
                  color: active ? 'var(--cl-accent-ink)' : 'var(--cl-ink-3)',
                }}
              >
                {f.label} <span style={{ opacity: 0.65 }}>{f.n}</span>
              </button>
            );
          })}
        </div>

        {/* the stream */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '8px 20px 24px' }}>
          {!sessionId && (
            <p className="cl-rail-empty">
              {remote
                ? `Waiting for the session on ${remote.hostName}…`
                : 'Waiting for the CLI session to register…'}
            </p>
          )}

          {sessionId && isError && (
            <QueryError
              title="Failed to load session data"
              error={error}
              onRetry={() => refetch()}
            />
          )}

          {sessionId && !isError && empty && filter === 'ALL' && (
            <p className="cl-rail-empty">
              Agents, skills and file changes will appear here as Claude works.
            </p>
          )}

          {visible.map(function row(e: FeedEvent): React.ReactNode {
            const open = expanded.has(e.id);
            if (e.run) {
              return (
                <div key={e.id}>
                  <FeedRow e={e} now={now} open={open} onActivate={() => activate(e)} />
                  {open && (
                    <div
                      style={{
                        marginLeft: 23,
                        paddingLeft: 10,
                        borderLeft: '1px solid var(--cl-line-soft)',
                      }}
                    >
                      {e.run.map(row)}
                    </div>
                  )}
                </div>
              );
            }
            return (
              <div key={e.id}>
                <FeedRow e={e} now={now} open={open} onActivate={() => activate(e)} />
                {open && e.items.length > 0 && (
                  <FeedOperations
                    items={e.items}
                    // Every call under a change row opens the same page: the
                    // file's change, with that call's diff among the others.
                    // Under a memory row, a call that changed the topic opens that
                    // same page; a read keeps its own view.
                    onOpenTool={
                      e.source.kind === 'change'
                        ? (() => {
                            const change = e.source.change;
                            return () => onOpenChange(change);
                          })()
                        : e.source.kind === 'memory'
                          ? (() => {
                              const change = memoryChanges.get(e.source.touch.path);
                              return (g: ToolGroup) =>
                                // `items` holds a read of the topic too: the change is what the
                                // file is, a read is still a read.
                                change?.items.includes(g) && g.use.name !== 'Read'
                                  ? onOpenChange(change)
                                  : onOpenTool(g);
                            })()
                          : onOpenTool
                    }
                  />
                )}
                {open && e.source.kind === 'task' && <TaskDetail event={e.source} />}
              </div>
            );
          })}

          {visible.length > 0 && (
            <div className="flex items-center" style={{ gap: 10, padding: '16px 0 0' }}>
              <span style={{ flex: 1, height: 1, background: 'var(--cl-line-soft)' }} />
              <span
                className="font-mono"
                style={{ fontSize: 9.5, letterSpacing: '0.1em', color: 'var(--cl-ink-4)' }}
              >
                SESSION START
              </span>
              <span style={{ flex: 1, height: 1, background: 'var(--cl-line-soft)' }} />
            </div>
          )}
        </div>

        {/* MESSAGES — who the session is talking to, pinned under the stream */}
        <MessagesDock
          threads={threads}
          now={now}
          onOpenExchange={remote ? undefined : onOpenExchange}
          onLocateTurn={locateTurn}
        />

        {/* The branch — the session's standing setup, pinned under the stream.
            A remote pane has one too: it is read off the host's own transcript. */}
        <EnvironmentStrip git={git} />
      </div>
    </aside>
  );
}
