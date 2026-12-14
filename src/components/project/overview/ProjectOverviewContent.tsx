import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { createPortal } from 'react-dom';
import {
  useMemoryProject,
  useProjectSessionRows,
  useProjectRules,
  useGlobalMcp,
  useAllSkills,
  useGlobalAgents,
  useProjectAgents,
  useCleanupPeriodDays,
  useActiveSessions,
  useSessionActivity,
} from '../../../hooks/useIPC';
import { View } from '../types';
import {
  fmt,
  fmtCost,
  fmtModel,
  modelFamily,
  sessionName,
  sessionTitle,
  formatTokens,
  buildModelMix,
} from '../utils';
import type { SessionSummary, ProjectSessionRow, MemoryTopic } from '../../../types';
import { ProjectDescription } from './ProjectDescription';
import { McpServerGrid } from '../mcp/McpServerGrid';
import { AgentsLiveView } from '../agents-live/AgentsLiveView';
import { TasksSection } from '../tasks/TasksSection';
import { claudeWorktree, projectDisplayName } from '../shared/projectName';
import { EmptyState } from '../shared/EmptyState';
import { ReadoutShell, ReadoutCell, ReadoutPart, ReadoutRule } from '../shared/ReadoutCard';
import { READOUT_RAMP } from '../shared/readout';
import { kTok } from '../terminal/mission-feed';
import { PlansSection } from '../plans/PlansSection';
import { WorkflowsSection } from '../workflows/WorkflowsSection';
import { TeamsSection } from '../teams/TeamsSection';
import { MemoryGraphView } from '../memory/MemoryGraphView';
import { buildMemoryGraph, relationSummary } from '../memory/graph';
import { MemoryPeekCard, type PeekPlacement } from '../memory/MemoryPeekCard';
import { useMemoryPeek } from '../memory/useMemoryPeek';
import { MEMORY_TYPE_TINT } from '../chat/utils';
import { ProjectConfigView } from '../settings/ProjectConfigView';
import { ProjectFilesSection } from '../files/ProjectFilesSection';
import { usePinnedProjects } from '../../../hooks/usePinnedProjects';
import { usePinnedSessions } from '../../../hooks/usePinnedSessions';
import { useSessionTags } from '../../../hooks/useSessionTags';
import { useMemoryTags } from '../../../hooks/useMemoryTags';
import { PinIcon } from '../shared/SearchPopover';
import { searchTriggerProps } from '../shared/searchTrigger';
import { TagChip } from '../sessions/TagChip';
import { TagBar } from '../sessions/TagBar';
import { TagPicker } from '../sessions/TagPicker';
import { SessionRowMenu } from '../sessions/SessionRowMenu';
import { DeleteSessionDialog } from '../shared/DeleteSessionDialog';
import { landingSessions as orderLanding, liveActivityLine, relativeWhen } from './session-rows';

// The two entry points a project hero offers, and the only place the app says
// which budget each one spends. Hoisted because the Teams header and the
// project hero draw them differently (compact glass pair vs. design 3b's pill
// + label) and the wording must not drift between the two.
const SDK_CHAT_TITLE =
  'In-app chat through the Agent SDK — billed to Agent SDK credits, separate from your subscription plan';
const CLAUDE_CODE_TITLE =
  'Opens the interactive claude CLI embedded in ClaudeLens, with a Mission Control panel and a switch to read the same session as SDK chat (Lens). Terminal usage counts against your subscription plan.';

function ChatGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 5h16v11H8l-4 4V5z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export type ProjectSection =
  | 'overview'
  | 'sessions'
  | 'memory'
  | 'skills'
  | 'agents'
  | 'mcp'
  | 'live-agents'
  | 'tasks'
  | 'plans'
  | 'workflows'
  | 'teams'
  | 'config'
  | 'files';

type Project = { hash: string; realPath: string };

function relIso(iso: string): string {
  const t = new Date(iso).getTime();
  if (isNaN(t)) return '';
  const diff = Math.floor((Date.now() - t) / 1000);
  if (diff < 60) return `${diff}s`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  if (diff < 86400 * 14) return `${Math.floor(diff / 86400)}d`;
  return `${Math.floor(diff / (86400 * 7))}w`;
}

// Compact absolute date for memory rows, so the date-sorted list reads in order
// (e.g. "Jun 27, 2026"). en-US like every other date in the app.
function tileDate(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' });
}

function shortWhen(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  // en-US, like every other date in the app: the UI is English-only, and the
  // it-IT month abbreviations this used to print ("10 ago") read as a bug next
  // to English column labels.
  return d.toLocaleString('en-US', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

const DAY_MS = 86_400_000;
const DEFAULT_RETENTION_DAYS = 30;

function normalizeRetentionDays(days: number): number {
  return Number.isFinite(days) && days > 0 ? Math.max(1, Math.round(days)) : DEFAULT_RETENTION_DAYS;
}

/** Width of the token breakdown card — needed both to draw it and to clamp it
 *  inside the window before it is drawn. */
const PEEK_W = 300;

/**
 * A slug title with a break opportunity after each underscore.
 *
 * A line breaker treats `_` as an ordinary character, so
 * `feedback_no_manual_app_launch` is a single unbreakable word and overflowed
 * its card, while the kebab-case names beside it wrapped on their hyphens. The
 * `<wbr>` marks where a break is allowed without putting any character into
 * the text — the name still copies out verbatim — and it breaks after the
 * separator, where the eye expects it, rather than mid-word as the CSS
 * fallback would.
 */
function SlugName({ text }: { text: string }) {
  const parts = text.split('_');
  return (
    <>
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i > 0 && '_'}
          {i > 0 && <wbr />}
          {part}
        </Fragment>
      ))}
    </>
  );
}

function pctOf(part: number, whole: number): number {
  return whole > 0 ? (part / whole) * 100 : 0;
}

/** Where a memory row's hover card sits: see `PeekPlacement`. Module-level so
 *  the hook's callbacks keep their identity across renders. */
const MEM_ROW_PEEK: PeekPlacement = { align: 'start', side: 'below' };
/** How many sessions the project landing shows before handing over to the
 *  Sessions subtab (design 3b, "All N →" in the head). Five, where the mock
 *  drew three: it was drawn in a 720px-tall frame, and on a real window three
 *  rows end the page halfway down. */
const LANDING_SESSIONS = 5;

export function ProjectView({
  project,
  section,
  historyFile,
  onNavigate,
  onToggleProjectSearch,
  onDeleteProject,
}: {
  project: Project;
  section: ProjectSection;
  historyFile?: string;
  onNavigate: (v: View) => void;
  onToggleProjectSearch: (anchor: HTMLElement) => void;
  onDeleteProject: (project: Project) => void;
}) {
  const { isPinned, togglePin } = usePinnedProjects();
  const pinnedNow = isPinned(project.hash);
  const { isPinned: isSessionPinned } = usePinnedSessions();
  const {
    tags: projectTags,
    tagCounts,
    tagsForSession,
    renameTag,
    deleteTag,
  } = useSessionTags(project.hash);
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const {
    tags: memTags,
    tagCounts: memTagCounts,
    tagsForMemory,
    toggleTagOnMemory,
    deleteTag: deleteMemTag,
    renameTag: renameMemTag,
  } = useMemoryTags(project.hash);
  const [memTagFilter, setMemTagFilter] = useState<string | null>(null);
  // The type legend over the list doubles as a filter: a key with counts next
  // to it that did nothing on click would be the only inert chips in the app.
  // Independent of the tag filter (both apply); "all" clears both.
  const [memTypeFilter, setMemTypeFilter] = useState<MemoryTopic['type'] | null>(null);
  // Optional grouping of the topic grid into sections by managed tag or by type
  // (a topic with several tags appears under each; untagged topics get their own
  // trailing group). Filters + sort still apply within each group.
  const [memGroupBy, setMemGroupBy] = useState<'none' | 'tag' | 'type'>('none');
  // Inline tag picker target for a memory tile (mirrors the session row picker).
  const [memPickerFor, setMemPickerFor] = useState<{ filename: string; rect: DOMRect } | null>(
    null
  );
  // Memory subtab layout: the list (filters/sort/group-by apply) or the graph of
  // the relations the topics declare between each other via [[wikilinks]].
  const [memLayout, setMemLayout] = useState<'list' | 'graph'>('list');
  const { data: memory } = useMemoryProject(project.hash);
  const { ownSessions, rows: sessions } = useProjectSessionRows(
    project,
    section === 'overview' || section === 'sessions'
  );
  const { data: rules = [] } = useProjectRules(project.realPath);
  const { data: mcpData } = useGlobalMcp();
  const { data: allSkills = [] } = useAllSkills(project.realPath);
  const { data: globalAgents = [] } = useGlobalAgents();
  const { data: projectAgents = [] } = useProjectAgents(project.realPath);
  const { data: cleanupDays = 30 } = useCleanupPeriodDays();

  // ── Live session (registry ~/.claude/sessions, push dal main) ──
  // Only the hero's `is-live` treatment reads it here: the PID/uptime readout
  // moved to the rail footer (design 5a), which owns the ticking clock.
  const { data: procs = [] } = useActiveSessions();
  const liveProc = procs.find(p => p.cwd === project.realPath);

  // Wall-clock for the retention window, kept in state so render never calls
  // Date.now() directly. The lazy initialiser runs once at mount, so the window
  // is correct on the FIRST render: seeding it from an effect left one frame
  // where `statsSessions` fell back to the whole history under a "/ 30d" label,
  // i.e. the band briefly printed project-wide totals as if they were the month's.
  // Hover/focus state of the token figure's breakdown card. The card is
  // portalled (the hero clips its children), so what is stored is where to pin
  // it in viewport coordinates, measured from the figure it explains.
  const tokenNumRef = useRef<HTMLDivElement>(null);
  const [tokenPeek, setTokenPeek] = useState<{ top: number; left: number } | null>(null);
  const openTokenPeek = useCallback(() => {
    const r = tokenNumRef.current?.getBoundingClientRect();
    if (!r) return;
    setTokenPeek({
      top: r.bottom + 8,
      // Clamped so the card never hangs off the right edge on a narrow window.
      left: Math.max(12, Math.min(r.left, window.innerWidth - PEEK_W - 12)),
    });
  }, []);
  const closeTokenPeek = useCallback(() => setTokenPeek(null), []);
  // A fixed card measured once would drift away from its figure on scroll, and
  // the pointer may never leave the cell while the page moves under it.
  useEffect(() => {
    if (!tokenPeek) return;
    const drop = () => setTokenPeek(null);
    window.addEventListener('scroll', drop, true);
    window.addEventListener('resize', drop);
    return () => {
      window.removeEventListener('scroll', drop, true);
      window.removeEventListener('resize', drop);
    };
  }, [tokenPeek]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  // ── Derived ──
  const projectName = projectDisplayName(project.realPath);
  const worktree = claudeWorktree(project.realPath);
  // Teams is an operational view rather than a project landing page. It keeps
  // the project controls in a compact context bar so the team roster is visible
  // in the first viewport.
  const isTeamsSection = section === 'teams';
  const retentionDays = normalizeRetentionDays(cleanupDays);
  const statsSessions = useMemo(() => {
    const cutoff = nowMs - retentionDays * DAY_MS;
    return ownSessions.filter(s => {
      const t = new Date(s.date).getTime();
      return !isNaN(t) && t >= cutoff && t <= nowMs;
    });
  }, [ownSessions, retentionDays, nowMs]);
  const sessionCount = statsSessions.length;
  const totalTokens = statsSessions.reduce((s, x) => s + x.totalTokens, 0);
  const totalCost = statsSessions.reduce((s, x) => s + x.estimatedCost, 0);
  const tokensFmt = formatTokens(totalTokens);
  // What the token figure is made of. `totalTokens` sums cache reads at full
  // weight even though they bill at a tenth of input, so on a long project the
  // headline number mostly measures re-read context — the composition is what
  // makes it honest, and it rides in the hover card rather than in the band.
  const tokenParts = useMemo(() => {
    const sum = (pick: (s: SessionSummary) => number) =>
      statsSessions.reduce((n, s) => n + pick(s), 0);
    const fresh = sum(s => s.inputTokens) + sum(s => s.outputTokens);
    const cacheRead = sum(s => s.cacheReadTokens);
    const cacheWrite = sum(s => s.cacheWriteTokens);
    const total = fresh + cacheRead + cacheWrite;
    return {
      fresh,
      cacheRead,
      cacheWrite,
      cacheSavings: sum(s => s.cacheSavings),
      cacheShare: total > 0 ? (cacheRead / total) * 100 : 0,
    };
  }, [statsSessions]);
  const lastActive = ownSessions[0]?.date;
  const modelMix = useMemo(() => buildModelMix(statsSessions), [statsSessions]);

  const rowIsPinned = useCallback(
    (s: ProjectSessionRow) => isSessionPinned(s.worktree?.project.hash ?? project.hash, s.filename),
    [isSessionPinned, project.hash]
  );
  const pinnedSessions = useMemo(() => sessions.filter(rowIsPinned), [sessions, rowIsPinned]);
  const hasPinnedSession = pinnedSessions.length > 0;
  // Pinned sessions live exclusively in their own section; the regular list
  // shows only the unpinned ones so a pinned session never appears twice.
  const unpinnedSessions = useMemo(
    () => sessions.filter(s => !rowIsPinned(s)),
    [sessions, rowIsPinned]
  );
  // Effective tag filter: a selection whose tag was deleted is treated as no
  // filter (derived, not an effect, so it can never get stuck on a stale tag).
  const activeTag = tagFilter && projectTags.some(t => t.name === tagFilter) ? tagFilter : null;
  const visibleSessions = useMemo(() => {
    if (!activeTag) return unpinnedSessions;
    return unpinnedSessions.filter(s =>
      tagsForSession(s.filename, s.worktree?.project.hash).includes(activeTag)
    );
  }, [unpinnedSessions, activeTag, tagsForSession]);
  const listTagCounts = useMemo(() => {
    const counts = { ...tagCounts };
    for (const s of sessions) {
      if (!s.worktree) continue;
      for (const tag of tagsForSession(s.filename, s.worktree.project.hash)) {
        counts[tag] = (counts[tag] ?? 0) + 1;
      }
    }
    return counts;
  }, [sessions, tagCounts, tagsForSession]);

  // Stable navigation callbacks shared by every session list: onNavigate is
  // setView (stable) and `project` is stable for this view's lifetime (ProjectView
  // is keyed by project hash upstream), so the rows' memo never breaks on them.
  const openTerminal = useCallback(
    (s: ProjectSessionRow) =>
      onNavigate({
        type: 'terminal',
        project: s.worktree?.project ?? project,
        resumeSessionId: s.filename.replace(/\.jsonl$/, ''),
        ...(s.worktree && { sessionsProject: project }),
      }),
    [onNavigate, project]
  );
  const openChat = useCallback(
    // The row's "Chat" action goes straight to the live SDK chat (resume mode,
    // composer at the bottom) — LiveChatView locks the composer itself when the
    // session is currently live in a terminal.
    (s: ProjectSessionRow) =>
      onNavigate({
        type: 'new-chat',
        project: s.worktree?.project ?? project,
        resumeSession: s,
        ...(s.worktree && { sessionsProject: project }),
      }),
    [onNavigate, project]
  );

  const memTopics = useMemo(
    () => [...(memory?.index ?? []), ...(memory?.projectLevelIndex ?? [])],
    [memory]
  );
  const topicContent = (filename: string) =>
    memory?.topics[filename] ?? memory?.projectLevelTopics[filename] ?? '';
  // Bodies of every topic, keyed by filename — the memory graph reads the
  // [[wikilinks]] out of them. Already in the IPC payload, so this is a merge,
  // not a read; memoized because it's the input of the graph build.
  const memoryContents = useMemo(
    () => ({ ...(memory?.topics ?? {}), ...(memory?.projectLevelTopics ?? {}) }),
    [memory]
  );
  // Un solo grafo per le due viste: la mappa lo disegna, l'elenco lo dice a
  // parole riga per riga. Costruirlo due volte rifarebbe la stessa regex su
  // tutto l'archivio e, peggio, lascerebbe le due viste libere di divergere.
  const memGraph = useMemo(
    () => buildMemoryGraph(memTopics, memoryContents),
    [memTopics, memoryContents]
  );
  const memNodeBy = useMemo(() => new Map(memGraph.nodes.map(n => [n.filename, n])), [memGraph]);
  // La stessa card di hover della mappa e dell'orbita: la riga porta solo il
  // titolo, e la descrizione si legge sostando — come su un nodo del grafo.
  // Qui parte dal bordo del titolo e sta sotto la riga, come un'espansione.
  const {
    peek: memPeek,
    schedulePeek: scheduleMemPeek,
    cancelPeek: cancelMemPeek,
  } = useMemoryPeek(memGraph, MEM_ROW_PEEK);
  const activeMemTag =
    memTagFilter && memTags.some(t => t.name === memTagFilter) ? memTagFilter : null;
  // Types actually present among topics, in the map's order — the legend over
  // the list and the "Group by Type" option both read them.
  const memTypeCounts = useMemo(() => {
    const counts = new Map<MemoryTopic['type'], number>();
    for (const t of memTopics) counts.set(t.type, (counts.get(t.type) ?? 0) + 1);
    return counts;
  }, [memTopics]);
  const presentMemTypes = useMemo(
    () => (['project', 'reference', 'feedback', 'user'] as const).filter(t => memTypeCounts.has(t)),
    [memTypeCounts]
  );
  const activeMemType = memTypeFilter && memTypeCounts.has(memTypeFilter) ? memTypeFilter : null;
  const visibleMemTopics = useMemo(() => {
    let list = memTopics;
    if (activeMemType) list = list.filter(t => t.type === activeMemType);
    if (activeMemTag) list = list.filter(t => tagsForMemory(t.filename).includes(activeMemTag));
    // Newest first, and only that: the toggle to flip it was a control in the
    // head for a question nobody asked of a memory list.
    return [...list].sort(
      (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)
    );
  }, [memTopics, activeMemType, activeMemTag, tagsForMemory]);
  // Group-by is only meaningful when there's something to group on; a stale mode
  // (e.g. 'tag' after the last tag is removed) degrades to a flat grid.
  const canGroupByTag = memTags.length > 0;
  const canGroupByType = presentMemTypes.length > 1;
  const activeMemGroup =
    (memGroupBy === 'tag' && canGroupByTag) || (memGroupBy === 'type' && canGroupByType)
      ? memGroupBy
      : 'none';
  const memGroups = useMemo(() => {
    type Group = { key: string; label: string; tint?: string; topics: MemoryTopic[] };
    if (activeMemGroup === 'type') {
      return presentMemTypes
        .map<Group>(ty => ({
          key: ty,
          label: ty,
          // The group head wears the type's dot: it is the same key the rows and
          // the legend use, so a section reads as "these rows" and not as a word.
          tint: MEMORY_TYPE_TINT[ty],
          topics: visibleMemTopics.filter(t => t.type === ty),
        }))
        .filter(g => g.topics.length > 0);
    }
    if (activeMemGroup === 'tag') {
      const groups = memTags
        .map<Group>(tag => ({
          key: `tag:${tag.name}`,
          label: `#${tag.name}`,
          topics: visibleMemTopics.filter(t => tagsForMemory(t.filename).includes(tag.name)),
        }))
        .filter(g => g.topics.length > 0);
      const untagged = visibleMemTopics.filter(t => tagsForMemory(t.filename).length === 0);
      if (untagged.length > 0)
        groups.push({ key: '__untagged__', label: 'Untagged', topics: untagged });
      return groups;
    }
    return [];
  }, [activeMemGroup, presentMemTypes, memTags, visibleMemTopics, tagsForMemory]);
  /**
   * Una memoria come riga: una riga sola, e la card di hover per il resto.
   *
   * Il titolo con i suoi tag accanto, come una riga di sessione porta i suoi
   * hashtag; a destra, solo quando c'è, `cited by N` — l'unica misura di
   * relazione che si legge a colpo d'occhio — e la data. La descrizione non
   * sta nella riga: si legge **sostando** sul titolo, nella stessa
   * `MemoryPeekCard` che la mappa apre su un nodo (tipo, nome, descrizione
   * intera, `cited by · cites · cluster`), così l'elenco è una colonna di
   * titoli che si scorre con l'occhio e la memoria si apre a richiesta. Il
   * pallino porta il tipo (`MEMORY_TYPE_TINT`, la stessa tinta della mappa; la
   * legenda sopra l'elenco è la sua chiave) ed è anellato quando la memoria è
   * l'hub del proprio gruppo. La forma precedente (design 2b) metteva sotto il
   * titolo la descrizione in mono, l'arco intero a parole — `↑ cited by 4 ·
   * cluster hub ↓ cites <nome> +2` — e i tag su una quarta riga, col tipo
   * ripetuto a destra: quattro registri mono da 10px uno sull'altro, che era
   * il "troppo incastrato" da cui è nato il ridisegno.
   */
  const renderMemRow = (t: MemoryTopic) => {
    const tTags = tagsForMemory(t.filename);
    const rel = relationSummary(memGraph, t.filename);
    const node = memNodeBy.get(t.filename);
    const tint = MEMORY_TYPE_TINT[t.type];
    const open = () => {
      cancelMemPeek();
      onNavigate({
        type: 'memory-topic',
        topic: t,
        content: topicContent(t.filename),
        hash: project.hash,
      });
    };
    // La card si ancora al titolo, non alla riga intera: centrata sulla riga
    // finirebbe a metà schermo, lontana da ciò su cui si sta sostando.
    const anchorOf = (row: HTMLElement) => row.querySelector('.t-name') ?? row;
    return (
      <div
        key={t.filename}
        role="button"
        tabIndex={0}
        className="cl-mem-row"
        onClick={open}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            open();
          }
          if (e.key === 'Escape') cancelMemPeek();
        }}
        onMouseEnter={e => node && scheduleMemPeek(node, anchorOf(e.currentTarget))}
        onMouseLeave={cancelMemPeek}
        onFocus={e => node && scheduleMemPeek(node, anchorOf(e.currentTarget), true)}
        onBlur={cancelMemPeek}
      >
        <span
          className={`dot${rel.isHub ? ' is-hub' : ''}`}
          style={{ background: tint, color: tint }}
          title={rel.isHub ? `${t.type} · hub of the "${rel.clusterLabel}" cluster` : t.type}
        />
        <div className="t-main">
          <div className="t-head">
            <span className="t-name">
              <SlugName text={t.name} />
            </span>
            <span className="t-tags" onClick={e => e.stopPropagation()}>
              {tTags.map(name => (
                <TagChip
                  key={name}
                  name={name}
                  tone="soft"
                  variant="plain"
                  removable
                  onRemove={() => toggleTagOnMemory(t.filename, name)}
                />
              ))}
              <button
                type="button"
                className="cl-row-tag-add"
                aria-label="Add tag"
                title="Add tag"
                data-haspicker={memPickerFor?.filename === t.filename}
                onClick={e => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  setMemPickerFor({ filename: t.filename, rect });
                }}
              >
                + tag
              </button>
            </span>
          </div>
        </div>
        <span className="t-cited">
          {rel.inDeg > 0 && (
            <>
              cited by {rel.inDeg}
              {rel.isHub && ' · hub'}
            </>
          )}
        </span>
        <span className="t-when">{t.createdAt ? tileDate(t.createdAt) : ''}</span>
      </div>
    );
  };

  // ── Project landing ──
  // Pins first, then the newest of the rest (the user's call, over design 3b's
  // recency-only order): a pin is "keep this one in reach", and the landing is
  // the one list the project opens on. Each row still says how old it is, so a
  // three-week-old pin in the top slot no longer reads as the last activity.
  const landingSessions = useMemo(
    () => orderLanding(sessions, rowIsPinned, LANDING_SESSIONS),
    [sessions, rowIsPinned]
  );

  const enabledMcp = useMemo(() => {
    const all = [...(mcpData?.cloudServers ?? []), ...(mcpData?.localServers ?? [])];
    return all.filter(s => !s.disabledProjectPaths.includes(project.realPath));
  }, [mcpData, project.realPath]);

  const skillCount = allSkills.length;
  const agents = useMemo(() => {
    const seen = new Map<string, (typeof globalAgents)[number]>();
    for (const a of [...projectAgents, ...globalAgents]) if (!seen.has(a.name)) seen.set(a.name, a);
    return [...seen.values()];
  }, [projectAgents, globalAgents]);
  const agentCount = agents.length;
  const memoryCount = memTopics.length;

  return (
    <div
      style={{
        position: 'relative',
        // The Agent View embeds its dispatch bar at the bottom; let this wrapper
        // fill the scroll viewport (flex column) so the bar pins to the bottom
        // instead of trailing a short session list mid-page. Other sections keep
        // their natural content height.
        ...(section === 'live-agents'
          ? { display: 'flex', flexDirection: 'column', flexGrow: 1 }
          : {}),
      }}
    >
      {/* ─── HERO ─────────────────────────────────────── */}
      <section
        className={`cl-hero${liveProc && !isTeamsSection ? ' is-live' : ''}${
          isTeamsSection ? ' cl-hero--compact cl-hero--teams' : ' cl-hero--band'
        }${section === 'overview' ? ' cl-hero--landing' : ''}`}
      >
        {/* Teams keeps the compact glass pair pinned top-right. The project
            hero drops it: design 3b puts the actions in flow under the metrics,
            where the page can give them a hierarchy. */}
        {isTeamsSection && (
          <div className="cl-hero-actions">
            <button
              className="cl-btn cl-btn--quiet"
              type="button"
              title={SDK_CHAT_TITLE}
              onClick={() => onNavigate({ type: 'new-chat', project })}
            >
              <ChatGlyph />
              SDK chat
            </button>
            <button
              className="cl-btn"
              type="button"
              title={CLAUDE_CODE_TITLE}
              onClick={() => onNavigate({ type: 'terminal', project })}
            >
              Open in Claude Code
            </button>
          </div>
        )}

        <div className="cl-eyebrow">
          <span className="pip" />
          {/* The path keeps its own case. The eyebrow is uppercase, and a
              path is not free text — `/Users/…` rendered as `/USERS/…` is a
              string that would not resolve, printed in the one place the page
              claims to say where the project lives. */}
          <span title={project.realPath}>
            {worktree ? 'Worktree of ' + projectDisplayName(worktree.parentPath) : 'Project'} ·{' '}
            <span className="path">{project.realPath}</span>
          </span>
          {isTeamsSection && <span className="cl-hero-section-label">Teams</span>}
          <button
            type="button"
            className={`cl-eyebrow-pin${pinnedNow ? ' is-pinned' : ''}`}
            title={pinnedNow ? 'Unpin project' : 'Pin project'}
            aria-label={pinnedNow ? 'Unpin project' : 'Pin project'}
            aria-pressed={pinnedNow}
            onClick={() => togglePin(project.hash)}
          >
            <PinIcon filled={pinnedNow} />
            <span>{pinnedNow ? 'Pinned' : 'Pin'}</span>
          </button>
        </div>

        {/* Name and description share one baseline (design 2a): a single
            typographic unit instead of two stacked blocks. The wrapper only
            goes flex under `.cl-hero--band`, so the Teams header is untouched. */}
        <div className="cl-h-title">
          <button
            className="cl-h-name"
            type="button"
            {...searchTriggerProps}
            onClick={e => onToggleProjectSearch(e.currentTarget)}
            aria-haspopup="dialog"
          >
            <span className="label-name">{projectName}</span>
            <span className="glyph">.</span>
            <span className="chev">↓</span>
          </button>

          {/* What the project is, in one line — derived from its CLAUDE.md and
              editable in place (the edit is stored in ClaudeLens' prefs, never
              written back to the file). The Teams hero is a compact operational
              header, so it keeps its meta line instead. */}
          {!isTeamsSection && (
            <ProjectDescription hash={project.hash} realPath={project.realPath} />
          )}
        </div>

        {isTeamsSection ? (
          <div className="cl-h-meta">
            <span>
              <b>{fmt(sessionCount)}</b> sessions / {retentionDays}d
            </span>
            {lastActive && (
              <>
                <span className="sep">·</span>
                <span>
                  last active <b>{relIso(lastActive)} ago</b>
                </span>
              </>
            )}
          </div>
        ) : (
          /* Metrics row (design 3b): four flat columns — a label and a
             figure each — in place of the hairline-divided band. The retention
             window is stated once, on the first column, and governs the row;
             the sparkline, the session delta and the per-cell small print went
             with the band, which is the point of the rewrite. */
          <>
            <div className="cl-hband">
              <div className="cl-hcell">
                <div className="lbl">Sessions / {retentionDays}d</div>
                <div className="num">{fmt(sessionCount)}</div>
              </div>

              <div
                className="cl-hcell cl-hcell--hover"
                onMouseEnter={openTokenPeek}
                onMouseLeave={closeTokenPeek}
              >
                <div className="lbl">Tokens</div>
                <div
                  className="num"
                  ref={tokenNumRef}
                  tabIndex={0}
                  onFocus={openTokenPeek}
                  onBlur={closeTokenPeek}
                >
                  {tokensFmt.value}
                  <small>{tokensFmt.unit}</small>
                </div>
                {/* Portalled to <body> on purpose: `.cl-hero` clips its children
                    (`overflow: hidden` keeps the live aura inside), so a card
                    anchored inside the cell was cut off at the hero's bottom
                    edge. Same move MemoryPeekCard makes. The composition of the
                    figure now lives only here — the band's "% cache read" line
                    is gone — so the dotted rule under the number is the
                    affordance. */}
                {tokenPeek &&
                  totalTokens > 0 &&
                  createPortal(
                    <ReadoutShell
                      title="TOKENS"
                      meta={`${retentionDays}d`}
                      style={{
                        position: 'fixed',
                        top: tokenPeek.top,
                        left: tokenPeek.left,
                        width: PEEK_W,
                      }}
                    >
                      <div className="flex" style={{ gap: 12, marginTop: 11 }}>
                        <ReadoutCell label="TOTAL" value={kTok(totalTokens)} />
                        <ReadoutCell
                          label="CACHE READ"
                          value={`${Math.round(tokenParts.cacheShare)}%`}
                        />
                        <ReadoutCell
                          label="SAVED"
                          value={fmtCost(tokenParts.cacheSavings)}
                          color="var(--cl-ok)"
                        />
                      </div>
                      <ReadoutRule />
                      <ReadoutPart
                        label="fresh in/out"
                        value={kTok(tokenParts.fresh)}
                        share={pctOf(tokenParts.fresh, totalTokens)}
                        color={READOUT_RAMP.soft}
                      />
                      <ReadoutPart
                        label="cache read"
                        value={kTok(tokenParts.cacheRead)}
                        share={pctOf(tokenParts.cacheRead, totalTokens)}
                        color={READOUT_RAMP.full}
                      />
                      <ReadoutPart
                        label="cache write"
                        value={kTok(tokenParts.cacheWrite)}
                        share={pctOf(tokenParts.cacheWrite, totalTokens)}
                        color={READOUT_RAMP.mid}
                      />
                    </ReadoutShell>,
                    document.body
                  )}
              </div>

              <div className="cl-hcell">
                <div className="lbl">Spend</div>
                <div className="num">{fmtCost(totalCost)}</div>
              </div>

              <div className="cl-hcell cl-hcell--mix">
                <div className="lbl">Models</div>
                {modelMix.length === 0 ? (
                  <div className="sub">No usage in this window</div>
                ) : (
                  <>
                    {/* A part-of-whole bar needs more than one visible part.
                        On a project that ran 99.6% Opus it drew a solid violet
                        block — a filled rectangle, saying only "all of it" —
                        while the legend under it read `Sonnet <1%`. When one
                        family takes the window, the legend says so on its own
                        and the bar is dropped. */}
                    {modelMix.filter(s => s.pct >= 1).length > 1 && (
                      <div className="cl-mixbar">
                        {modelMix.map(slice => (
                          <i
                            key={slice.key}
                            className={`seg ${slice.key}`}
                            style={{ width: `${slice.pct}%` }}
                            title={`${slice.label} · ${fmt(slice.tokens)} tok · ${slice.sessions} ${
                              slice.sessions === 1 ? 'session' : 'sessions'
                            }`}
                          />
                        ))}
                      </div>
                    )}
                    {/* One line, dot-separated: bar plus a stacked legend was the
                        same share encoded twice, over two rows. */}
                    <div className="cl-mixlegend">
                      {modelMix.map(slice => (
                        <span key={slice.key}>
                          <i className={`dot ${slice.key}`} />
                          {slice.label} {slice.pctLabel}%
                        </span>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* One action (design 3b): a terracotta pill for the thing the page
                is actually for, SDK chat as a label beside it. Both keep the
                tooltip that says which budget each one spends — the only place
                the app draws that line. */}
            <div className="cl-hero-cta-row">
              <button
                className="cl-hero-cta"
                type="button"
                title={CLAUDE_CODE_TITLE}
                onClick={() => onNavigate({ type: 'terminal', project })}
              >
                Open in Claude Code
              </button>
              <button
                className="cl-hero-alt"
                type="button"
                title={SDK_CHAT_TITLE}
                onClick={() => onNavigate({ type: 'new-chat', project })}
              >
                SDK chat
              </button>
            </div>
          </>
        )}
      </section>

      {/* ─── SECTION CONTENT ──────────────────────────── */}
      {section === 'overview' && (
        /* Design 3b: the landing is the hero and one list, nothing else. The
           Memory cards, the CLAUDE.md cascade and the Skills/Agents/MCP/Rules
           strip were previews of things the rail already counts one click
           away; the cascade moved to Config, where a configuration belongs. */
        <section className="cl-section cl-section--landing">
          <div className="cl-sec-head cl-sec-head--rule">
            <h2>Recent sessions</h2>
            <button
              className="all"
              type="button"
              onClick={() => onNavigate({ type: 'sessions', project })}
            >
              All {fmt(sessions.length)}
            </button>
          </div>
          {/* The same rows as the Sessions view, on purpose: the landing used to
              draw its own two-line record (design 3b, `RecentSessionRows`) and
              the two lists read as two different things for the same session.
              No `pageSize` — the head already says `All {N} →`, a "1–5 of 5"
              footer under it would count the same five twice. */}
          <SessionRows
            sessions={landingSessions}
            projectHash={project.hash}
            cleanupDays={cleanupDays}
            onOpen={openTerminal}
            onOpenChat={openChat}
          />
        </section>
      )}

      {section === 'sessions' && (
        <>
          <PinnedSessionsSection
            sessions={pinnedSessions}
            projectHash={project.hash}
            cleanupDays={cleanupDays}
            onOpen={openTerminal}
            onOpenChat={openChat}
            style={{ paddingTop: 38 }}
          />
          <section className="cl-section" style={{ paddingTop: hasPinnedSession ? undefined : 38 }}>
            <div className="cl-sec-head">
              <h2>Sessions</h2>
              <span className="ct">
                {activeTag
                  ? `${visibleSessions.length} tagged #${activeTag}`
                  : `${unpinnedSessions.length} total · sorted by last activity`}
              </span>
              {/* The tag filter rides the head, next to the count it filters —
                  as its own band below it cost a hairline and 28px for two
                  words. No "SDK chat" here either: the hero already carries it
                  next to "Open in Claude Code". */}
              <TagBar
                tags={projectTags}
                counts={listTagCounts}
                activeTag={activeTag}
                totalCount={sessions.length}
                onSelect={setTagFilter}
                onRename={renameTag}
                onDelete={deleteTag}
              />
            </div>
            {visibleSessions.length === 0 ? (
              <div className="cl-empty">
                {activeTag ? `No sessions tagged #${activeTag}.` : 'No sessions yet.'}
              </div>
            ) : (
              <SessionRows
                key={activeTag ?? '__all__'}
                sessions={visibleSessions}
                projectHash={project.hash}
                cleanupDays={cleanupDays}
                pageSize={60}
                onOpen={openTerminal}
                onOpenChat={openChat}
              />
            )}
          </section>
        </>
      )}

      {section === 'memory' && (
        <section className="cl-section" style={{ paddingTop: 38 }}>
          <div className="cl-sec-head">
            <h2>Project memory</h2>
            {/* Gli stessi totali che apre la mappa, nella riga del titolo e non
                in una fascia propria: passare da una vista all'altra deve
                cambiare la forma, non i dati. */}
            <span className="ct">
              {memoryCount} {memoryCount === 1 ? 'topic' : 'topics'}
              {memTopics.length > 1 &&
                ` · ${memGraph.links.length} ${memGraph.links.length === 1 ? 'link' : 'links'} · ${
                  memGraph.clusters.length
                } ${memGraph.clusters.length === 1 ? 'cluster' : 'clusters'}`}
            </span>
            {memTopics.length > 1 && (
              <div className="cl-seg cl-seg--paper" style={{ marginLeft: 'auto' }}>
                <button
                  type="button"
                  className={memLayout === 'list' ? 'on' : ''}
                  onClick={() => setMemLayout('list')}
                >
                  List
                </button>
                <button
                  type="button"
                  className={memLayout === 'graph' ? 'on' : ''}
                  onClick={() => setMemLayout('graph')}
                  title="Relations declared between memories via [[wikilinks]]"
                >
                  Graph
                </button>
              </div>
            )}
          </div>
          {memLayout === 'graph' ? (
            <MemoryGraphView
              graph={memGraph}
              onOpenTopic={t =>
                onNavigate({
                  type: 'memory-topic',
                  topic: t,
                  content: topicContent(t.filename),
                  hash: project.hash,
                })
              }
            />
          ) : (
            <>
              {/* Una riga sola sopra l'elenco: la legenda dei tipi (che è anche
                  un filtro, e la chiave dei pallini delle righe), i tag gestiti
                  e, a destra, il group-by. Prima erano tre fasce con tre
                  filetti — totali, tag, group-by — prima della prima riga. */}
              {memTopics.length > 1 && (
                <div className="cl-mem-toolbar">
                  <div className="cl-mem-filters">
                    <button
                      type="button"
                      className={`cl-tagbar-all${!activeMemType && !activeMemTag ? ' on' : ''}`}
                      onClick={() => {
                        setMemTypeFilter(null);
                        setMemTagFilter(null);
                      }}
                    >
                      all <span className="ct">{memTopics.length}</span>
                    </button>
                    <div className="cl-mem-types" role="group" aria-label="Filter by type">
                      {presentMemTypes.map(ty => (
                        <button
                          key={ty}
                          type="button"
                          className={`cl-mem-type${activeMemType === ty ? ' on' : ''}`}
                          aria-pressed={activeMemType === ty}
                          onClick={() => setMemTypeFilter(activeMemType === ty ? null : ty)}
                        >
                          <i style={{ background: MEMORY_TYPE_TINT[ty] }} />
                          {ty} <span className="ct">{memTypeCounts.get(ty)}</span>
                        </button>
                      ))}
                    </div>
                    {memTags.length > 0 && (
                      <TagBar
                        tags={memTags}
                        counts={memTagCounts}
                        activeTag={activeMemTag}
                        totalCount={memTopics.length}
                        onSelect={setMemTagFilter}
                        onRename={renameMemTag}
                        onDelete={deleteMemTag}
                        showAll={false}
                      />
                    )}
                  </div>
                  {(canGroupByTag || canGroupByType) && (
                    <div className="cl-mem-groupby">
                      <span className="lbl">Group by</span>
                      <button
                        type="button"
                        className={`cl-tagbar-all${activeMemGroup === 'none' ? ' on' : ''}`}
                        onClick={() => setMemGroupBy('none')}
                      >
                        None
                      </button>
                      {canGroupByTag && (
                        <button
                          type="button"
                          className={`cl-tagbar-all${activeMemGroup === 'tag' ? ' on' : ''}`}
                          onClick={() => setMemGroupBy('tag')}
                        >
                          Tag
                        </button>
                      )}
                      {canGroupByType && (
                        <button
                          type="button"
                          className={`cl-tagbar-all${activeMemGroup === 'type' ? ' on' : ''}`}
                          onClick={() => setMemGroupBy('type')}
                        >
                          Type
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
              {memTopics.length === 0 ? (
                <EmptyState
                  icon="note"
                  title="No memory topics yet."
                  hint="Claude writes one here the first time it learns something worth remembering about this project."
                />
              ) : visibleMemTopics.length === 0 ? (
                <div className="cl-empty">No topics match these filters.</div>
              ) : activeMemGroup === 'none' ? (
                <div className="cl-mem-rows">{visibleMemTopics.map(renderMemRow)}</div>
              ) : (
                memGroups.map(g => (
                  <div key={g.key} className="cl-mem-group">
                    <div className="cl-mem-group-head">
                      <span className="lbl">
                        {g.tint && <i style={{ background: g.tint }} />}
                        {g.label}
                      </span>
                      <span className="ct">{g.topics.length}</span>
                    </div>
                    <div className="cl-mem-rows">{g.topics.map(renderMemRow)}</div>
                  </div>
                ))
              )}
              {/* Il debito di connessione, dichiarato come lo dichiara la mappa:
                  qui non c'è una posizione che possa mostrarlo, quindi si conta. */}
              {memTopics.length > 1 && (
                <div className="cl-mem-relnote">
                  {memGraph.loners.length === 0
                    ? `All ${memGraph.nodes.length} connected`
                    : `${memGraph.loners.length} unconnected`}
                  {' · '}
                  {memGraph.affinities.length === 0
                    ? 'no suggested affinity'
                    : `${memGraph.affinities.length} suggested ${
                        memGraph.affinities.length === 1 ? 'affinity' : 'affinities'
                      } — see Graph`}
                </div>
              )}
              {memPickerFor && (
                <TagPicker
                  anchorRect={memPickerFor.rect}
                  allTags={memTags}
                  selected={tagsForMemory(memPickerFor.filename)}
                  onToggle={name => toggleTagOnMemory(memPickerFor.filename, name)}
                  onClose={() => setMemPickerFor(null)}
                />
              )}
              {memPeek && <MemoryPeekCard anchor={memPeek} />}
            </>
          )}
        </section>
      )}

      {section === 'skills' && (
        <section className="cl-section" style={{ paddingTop: 38 }}>
          <div className="cl-sec-head">
            <h2>Skills</h2>
            <span className="ct">{skillCount} available</span>
            <button
              className="all"
              type="button"
              onClick={() => onNavigate({ type: 'skill-create', project })}
            >
              + New
            </button>
          </div>
          {skillCount === 0 ? (
            <div className="cl-empty">No skills available for this project.</div>
          ) : (
            <div className="cl-tile-grid">
              {allSkills.map((s, i) => (
                <button
                  key={s.path}
                  type="button"
                  className={`cl-tile ${i === 0 ? 'accent' : ''}`}
                  onClick={() => onNavigate({ type: 'skill-detail', skill: s })}
                >
                  <span className="glyph">{(s.name[0] ?? '?').toUpperCase()}</span>
                  <div style={{ minWidth: 0 }}>
                    <div
                      className="t-name"
                      style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                    >
                      /{s.name}
                      <span
                        title={
                          s.scope === 'project'
                            ? 'Defined in this project (.claude/skills)'
                            : 'Defined globally (~/.claude/skills)'
                        }
                        style={{
                          fontSize: 10,
                          fontFamily: 'var(--font-mono)',
                          padding: '1px 5px',
                          borderRadius: 4,
                          letterSpacing: '0.05em',
                          lineHeight: 1.4,
                          background:
                            s.scope === 'project'
                              ? 'var(--cl-accent-soft)'
                              : 'color-mix(in srgb, var(--cl-ink-3) 14%, transparent)',
                          color: s.scope === 'project' ? 'var(--cl-accent-ink)' : 'var(--cl-ink-3)',
                        }}
                      >
                        {s.scope}
                      </span>
                    </div>
                    <div className="t-desc">{s.description || '—'}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {section === 'agents' && (
        <section className="cl-section" style={{ paddingTop: 38 }}>
          <div className="cl-sec-head">
            <h2>Agents</h2>
            <span className="ct">{agentCount} available · delegate-and-summarize</span>
            <button
              className="all"
              type="button"
              onClick={() => onNavigate({ type: 'agent-create', project })}
            >
              + New
            </button>
          </div>
          {agentCount === 0 ? (
            <div className="cl-empty">No agents available for this project.</div>
          ) : (
            <div className="cl-tile-grid">
              {agents.map((a, i) => {
                const glyphs = ['◐', '◑', '◒', '◓'];
                const mode = a.disableModelInvocation ? 'manual' : 'auto';
                const issues = [
                  ...(a.missingRequired.length > 0
                    ? [
                        {
                          label: `missing ${a.missingRequired.join(', ')}`,
                          title: `Missing required frontmatter: ${a.missingRequired.join(', ')}`,
                        },
                      ]
                    : []),
                  ...(a.filenameHasSpaces
                    ? [
                        {
                          label: 'spaces in filename',
                          title:
                            'Claude Code requires agent file names without spaces — this agent may not be loaded.',
                        },
                      ]
                    : []),
                ];
                return (
                  <button
                    key={a.path}
                    type="button"
                    className={`cl-tile ${i === 0 ? 'accent' : ''}`}
                    onClick={() => onNavigate({ type: 'agent-detail', agent: a })}
                  >
                    <span className="glyph">{glyphs[i % glyphs.length]}</span>
                    <div style={{ minWidth: 0 }}>
                      <div
                        className="t-name"
                        style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                      >
                        {a.name}
                        <span
                          title={
                            a.scope === 'project'
                              ? 'Defined in this project (.claude/agents)'
                              : 'Defined globally (~/.claude/agents)'
                          }
                          style={{
                            fontSize: 10,
                            fontFamily: 'var(--font-mono)',
                            padding: '1px 5px',
                            borderRadius: 4,
                            letterSpacing: '0.05em',
                            lineHeight: 1.4,
                            background:
                              a.scope === 'project'
                                ? 'var(--cl-accent-soft)'
                                : 'color-mix(in srgb, var(--cl-ink-3) 14%, transparent)',
                            color:
                              a.scope === 'project' ? 'var(--cl-accent-ink)' : 'var(--cl-ink-3)',
                          }}
                        >
                          {a.scope}
                        </span>
                        {issues.map(issue => (
                          <span
                            key={issue.label}
                            title={issue.title}
                            style={{
                              fontSize: 10,
                              fontFamily: 'var(--font-mono)',
                              background: 'color-mix(in srgb, #f59e0b 20%, transparent)',
                              color: '#f59e0b',
                              padding: '1px 5px',
                              borderRadius: 4,
                              letterSpacing: '0.05em',
                              lineHeight: 1.4,
                            }}
                          >
                            {issue.label}
                          </span>
                        ))}
                      </div>
                      <div className="t-desc">{a.description || '—'}</div>
                    </div>
                    <span className="t-meta">
                      {a.model ? `${fmtModel(a.model)} · ` : ''}
                      <b>{mode}</b>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      )}

      {section === 'mcp' && (
        <section className="cl-section" style={{ paddingTop: 38 }}>
          {enabledMcp.length === 0 ? (
            <>
              <div className="cl-sec-head">
                <h2>MCP servers</h2>
                <span className="ct">0 active · project-scoped</span>
                <button
                  className="all"
                  type="button"
                  onClick={() => onNavigate({ type: 'global-mcp' })}
                >
                  Manage
                </button>
              </div>
              <div className="cl-empty">No MCP servers active for this project.</div>
            </>
          ) : (
            <McpServerGrid
              servers={enabledMcp}
              onSelect={s =>
                onNavigate({
                  type: 'mcp-detail',
                  server: s,
                  totalProjects: s.enabledInProjects + s.disabledInProjects,
                })
              }
              headerAction={
                <button
                  className="all"
                  type="button"
                  onClick={() => onNavigate({ type: 'global-mcp' })}
                >
                  Manage
                </button>
              }
            />
          )}

          <div className="cl-sec-head" style={{ marginTop: 42 }}>
            <h2>Conditional rules</h2>
            <span className="ct">
              {rules.length} {rules.length === 1 ? 'rule' : 'rules'} · path-scoped
            </span>
          </div>
          {rules.length === 0 ? (
            <div className="cl-empty">No conditional rules.</div>
          ) : (
            <div className="cl-rules">
              {rules.map(r => (
                <div key={r.filename} className="cl-rule">
                  <span className="rname">{r.filename}</span>
                  <span className="rwhen">
                    {r.paths && r.paths.length > 0 ? `path: ${r.paths.join(', ')}` : 'always'}
                  </span>
                  <span className="ron">
                    <span className="led" /> on
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {section === 'tasks' && (
        <TasksSection
          project={project}
          onOpenChat={s =>
            onNavigate({
              type: 'terminal',
              project,
              resumeSessionId: s.filename.replace(/\.jsonl$/, ''),
            })
          }
        />
      )}

      {section === 'plans' && (
        <PlansSection
          project={project}
          onOpenChat={s =>
            onNavigate({
              type: 'terminal',
              project,
              resumeSessionId: s.filename.replace(/\.jsonl$/, ''),
            })
          }
          onOpenPlan={plan => onNavigate({ type: 'plan-detail', project, plan })}
        />
      )}

      {section === 'workflows' && (
        <WorkflowsSection
          project={project}
          onOpenChat={s =>
            onNavigate({
              type: 'terminal',
              project,
              resumeSessionId: s.filename.replace(/\.jsonl$/, ''),
            })
          }
          onOpenRun={(sessionId, runId) =>
            onNavigate({ type: 'workflow-detail', project, sessionId, runId })
          }
        />
      )}

      {section === 'teams' && (
        <TeamsSection
          project={project}
          onOpenChat={s =>
            onNavigate({
              type: 'terminal',
              project,
              resumeSessionId: s.filename.replace(/\.jsonl$/, ''),
            })
          }
          onOpenTeam={teamName => onNavigate({ type: 'team-detail', project, teamName })}
        />
      )}

      {section === 'live-agents' && (
        <AgentsLiveView
          embedded
          hideHero
          project={project}
          onBack={() => onNavigate({ type: 'overview' })}
          onOpenSession={(p, s, bg) =>
            onNavigate({
              type: 'terminal',
              project: p,
              resumeSessionId: s.filename.replace(/\.jsonl$/, ''),
              attachJobId: bg?.alive ? bg.jobId : undefined,
              from: 'agents-live',
            })
          }
        />
      )}

      {section === 'files' && <ProjectFilesSection project={project} historyFile={historyFile} />}

      {section === 'config' && (
        <ProjectConfigView
          project={project}
          onNavigate={onNavigate}
          onDeleteProject={() => onDeleteProject(project)}
        />
      )}
    </div>
  );
}

function sessionAgeDays(date: string): number {
  return Math.floor((Date.now() - new Date(date).getTime()) / 86_400_000);
}

/** Badge for a session currently running in a terminal (active-sessions registry). */
function LiveTag() {
  return (
    <span
      title="This session is running in your terminal right now"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        fontFamily: 'var(--font-mono)',
        fontSize: 9,
        letterSpacing: '0.1em',
        textTransform: 'uppercase',
        color: 'var(--cl-ok)',
        userSelect: 'none',
        flexShrink: 0,
      }}
    >
      <span
        aria-hidden
        style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--cl-ok)' }}
      />
      live
    </span>
  );
}

/** How long until `cleanupPeriodDays` deletes the session — drawn only in the
 *  last week. A countdown on every row (`23d`, `26d`, …) was a column of faint
 *  numbers nobody acts on; the chip is worth its place when it is close. */
const EXPIRY_NOTICE_DAYS = 7;

function ExpiryTag({ date, cleanupDays }: { date: string; cleanupDays: number }) {
  const remaining = cleanupDays - sessionAgeDays(date);
  if (remaining > EXPIRY_NOTICE_DAYS) return null;
  let color: string;
  let opacity: number;
  let label: string;

  if (remaining <= 0) {
    color = 'oklch(0.60 0.18 25)';
    opacity = 1;
    label = 'expired';
  } else if (remaining <= 3) {
    color = 'oklch(0.60 0.18 25)';
    opacity = 1;
    label = `${remaining}d`;
  } else {
    color = 'oklch(0.65 0.15 55)';
    opacity = 0.9;
    label = `${remaining}d`;
  }

  return (
    <span
      title={`Auto-deleted after ${cleanupDays} days · cleanupPeriodDays in ~/.claude/settings.json`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 3,
        fontFamily: 'var(--font-mono)',
        fontSize: 9,
        letterSpacing: '0.1em',
        textTransform: 'uppercase',
        color,
        opacity,
        userSelect: 'none',
        flexShrink: 0,
      }}
    >
      <svg
        width="7"
        height="7"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
      >
        <circle cx="12" cy="12" r="10" />
        <polyline points="12 6 12 12 16 14" />
      </svg>
      {label}
    </span>
  );
}

function PinnedSessionsSection({
  sessions,
  projectHash,
  cleanupDays,
  onOpen,
  onOpenChat,
  style,
}: {
  sessions: ProjectSessionRow[];
  projectHash: string;
  cleanupDays: number;
  onOpen: (s: ProjectSessionRow) => void;
  onOpenChat: (s: ProjectSessionRow) => void;
  style?: CSSProperties;
}) {
  if (sessions.length === 0) return null;
  return (
    <section className="cl-section" style={style}>
      <div className="cl-sec-head">
        <h2>Pinned sessions</h2>
        <span className="ct">{sessions.length} pinned</span>
      </div>
      <SessionRows
        sessions={sessions}
        projectHash={projectHash}
        cleanupDays={cleanupDays}
        onOpen={onOpen}
        onOpenChat={onOpenChat}
      />
    </section>
  );
}

type SessionRowProps = {
  session: ProjectSessionRow;
  pinned: boolean;
  live: boolean;
  // What a live session is doing, from the registry and its tail digest
  // (`liveActivityLine`); null when there is nothing to claim. Primitives, so
  // the memo comparator can see a change without a fresh object every push.
  liveLine: string | null;
  liveWaiting: boolean;
  // The list's minute clock, so "5m ago" ages without a refetch.
  now: number;
  tags: string[];
  cleanupDays: number;
  pickerOpen: boolean;
  onOpen: (s: ProjectSessionRow) => void;
  onOpenChat: (s: ProjectSessionRow) => void;
  onTogglePin: (s: ProjectSessionRow) => void;
  onAddTag: (s: ProjectSessionRow, rect: DOMRect) => void;
  onRemoveTag: (s: ProjectSessionRow, tag: string) => void;
  onDelete: (s: ProjectSessionRow) => void;
};

// The session list re-renders on every active-sessions heartbeat and every
// `data:changed`; this comparator lets an individual row skip those unless its
// own data actually changed. `session` is compared by reference — React Query's
// structural sharing (on by default) keeps an unchanged session referentially
// stable across a refetch — and `tags` shallowly, because the tags hook returns
// a fresh `[]` for untagged sessions each render. Callbacks are stable by
// construction (useCallback / latest-ref in SessionRows) and not compared.
function sessionRowEqual(a: SessionRowProps, b: SessionRowProps): boolean {
  if (
    a.session !== b.session ||
    a.pinned !== b.pinned ||
    a.live !== b.live ||
    a.liveLine !== b.liveLine ||
    a.liveWaiting !== b.liveWaiting ||
    a.now !== b.now ||
    a.cleanupDays !== b.cleanupDays ||
    a.pickerOpen !== b.pickerOpen ||
    a.tags.length !== b.tags.length
  ) {
    return false;
  }
  for (let i = 0; i < a.tags.length; i++) {
    if (a.tags[i] !== b.tags[i]) return false;
  }
  return true;
}

const SessionRow = memo(function SessionRow({
  session: s,
  pinned,
  live,
  liveLine,
  liveWaiting,
  now,
  tags,
  cleanupDays,
  pickerOpen,
  onOpen,
  onOpenChat,
  onTogglePin,
  onAddTag,
  onRemoveTag,
  onDelete,
}: SessionRowProps) {
  const fam = modelFamily(s.model);
  // No name of any kind on disk → sessionTitle() falls back to the placeholder,
  // which the row prints in the muted italic of the mock. Asked through
  // `sessionName` rather than re-listing the fields: a row that re-derives the
  // precedence is a row that misses the next record Claude Code adds — a
  // `/rename`d session printed its name in the "Untitled" italic.
  const untitled = sessionName(s) === null;
  return (
    <div
      role="button"
      tabIndex={0}
      className={`cl-srow${pinned ? ' is-pinned' : ''}`}
      onClick={() => onOpen(s)}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(s);
        }
      }}
    >
      <button
        type="button"
        className={`cl-srow-pin${pinned ? ' pinned' : ''}`}
        title={pinned ? 'Unpin session' : 'Pin session'}
        aria-label={pinned ? 'Unpin session' : 'Pin session'}
        onClick={e => {
          e.stopPropagation();
          onTogglePin(s);
        }}
        onKeyDown={e => e.stopPropagation()}
      >
        <PinIcon filled={pinned} />
      </button>
      {/* Two lines: the title and what tells the session apart, then the model
          — followed, while it runs, by what it is doing. No ordinal: with pins
          first a rank number no longer read as the list's order. */}
      <span className="cl-srow-main">
        <span className="cl-srow-head">
          {/* The session's `/color`, worn by the title — see `.cl-scolor` in
              index.css for why it is not a dot (the row already has the green
              LIVE one and the model's). Nothing is added when the session
              carries no colour. */}
          <span
            className={`title${untitled ? ' is-untitled' : ''}${
              s.agentColor ? ` is-coloured ${s.agentColor}` : ''
            }`}
            title={s.agentColor ? `Session colour: ${s.agentColor}` : undefined}
          >
            {sessionTitle(s)}
          </span>
          {live &&
            (liveWaiting ? <span className="cl-srow-needs-you">Needs you</span> : <LiveTag />)}
          <ExpiryTag date={s.date} cleanupDays={cleanupDays} />
          {/* rendered only when there are tags: an empty flex item would still
              take the head's gap */}
          {tags.length > 0 && (
            <span className="cl-srow-tags" onClick={e => e.stopPropagation()}>
              {tags.map(t => (
                <TagChip
                  key={t}
                  name={t}
                  variant="plain"
                  tone="soft"
                  removable
                  onRemove={() => onRemoveTag(s, t)}
                />
              ))}
            </span>
          )}
        </span>
        {/* The model always stays; what a live session is doing follows it on
            the same line rather than taking its place. */}
        <span className={`cl-srow-sub model ${fam}`}>
          <span className="dot" />
          <span className="name">{s.model ? fmtModel(s.model) : '—'}</span>
          {s.worktree && (
            <span className="txt" title={s.worktree.project.realPath}>
              Worktree · {s.worktree.name}
            </span>
          )}
          {liveLine && (
            <span className="act" title={liveLine}>
              {!liveWaiting && <span className="act-dot" />}
              <span className="txt">{liveLine}</span>
            </span>
          )}
        </span>
      </span>

      <span className="meta">
        <span className="toks" title={`${fmt(s.totalTokens)} tokens`}>
          {kTok(s.totalTokens)} tok
        </span>
        <span className="msg">{fmt(s.messageCount)} msg</span>
        <span className="when" title={shortWhen(s.date)}>
          {relativeWhen(s.date, now)}
        </span>
      </span>

      <SessionRowMenu
        title={sessionTitle(s)}
        pinned={pinned}
        pickerOpen={pickerOpen}
        onOpenChat={() => onOpenChat(s)}
        onAddTag={rect => onAddTag(s, rect)}
        onTogglePin={() => onTogglePin(s)}
        onDelete={() => onDelete(s)}
      />
    </div>
  );
}, sessionRowEqual);

export function SessionRows({
  sessions,
  projectHash,
  cleanupDays,
  onOpen,
  onOpenChat,
  pageSize,
}: {
  sessions: ProjectSessionRow[];
  projectHash: string;
  cleanupDays: number;
  onOpen: (s: ProjectSessionRow) => void;
  onOpenChat: (s: ProjectSessionRow) => void;
  // When set, only the first `pageSize` rows mount, behind a "Show more" button
  // (the full Sessions view, with hundreds of rows). Omitted for the small
  // pinned/preview lists, which render in full.
  pageSize?: number;
}) {
  const { isPinned, togglePin } = usePinnedSessions();
  const { data: activeSessions = [] } = useActiveSessions();
  // One subscription for the whole list, never one per row: the Sessions view
  // mounts dozens of rows and only the live ones read it.
  const { data: activity = [] } = useSessionActivity();
  const liveById = useMemo(
    () => new Map(activeSessions.filter(a => a.sessionId).map(a => [a.sessionId, a])),
    [activeSessions]
  );
  const activityById = useMemo(() => new Map(activity.map(a => [a.sessionId, a])), [activity]);
  // The "5m ago" column ages while the page sits open; without a clock a row
  // nobody refetched would keep saying "now" for an hour.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  const { tagsIn, tagsForSession, toggleTagOnSession, removeTagFromSession } =
    useSessionTags(projectHash);
  const [pickerFor, setPickerFor] = useState<{ session: ProjectSessionRow; rect: DOMRect } | null>(
    null
  );
  const [deleteFor, setDeleteFor] = useState<ProjectSessionRow | null>(null);
  const pickerHash = pickerFor?.session.worktree?.project.hash ?? projectHash;

  // Progressive rendering: cap mounted rows when a pageSize is given. The list is
  // remounted (keyed by project + tag filter at the call site) when its identity
  // changes, so `shown` resets then — a plain watcher refetch never does.
  const [shown, setShown] = useState(pageSize ?? Infinity);

  // onOpen/onOpenChat are already referentially stable (useCallback in
  // ProjectView), so they pass straight to the memoized rows; the rest wrap
  // stable hook fns / setState.
  const handleTogglePin = useCallback(
    (s: ProjectSessionRow) => togglePin(s.worktree?.project.hash ?? projectHash, s.filename),
    [togglePin, projectHash]
  );
  const handleAddTag = useCallback(
    (session: ProjectSessionRow, rect: DOMRect) => setPickerFor({ session, rect }),
    []
  );
  const handleRemoveTag = useCallback(
    (s: ProjectSessionRow, tag: string) =>
      removeTagFromSession(s.filename, tag, s.worktree?.project.hash),
    [removeTagFromSession]
  );
  const handleDelete = useCallback((s: ProjectSessionRow) => setDeleteFor(s), []);

  if (sessions.length === 0) return <div className="cl-empty">No sessions yet.</div>;

  const visible = shown >= sessions.length ? sessions : sessions.slice(0, shown);
  const remaining = sessions.length - visible.length;

  return (
    <div className="cl-srows">
      {visible.map(s => {
        const id = s.filename.replace(/\.jsonl$/, '');
        const hash = s.worktree?.project.hash ?? projectHash;
        const entry = liveById.get(id);
        const line = liveActivityLine(entry, activityById.get(id));
        return (
          <SessionRow
            key={hash + ':' + s.filename}
            session={s}
            pinned={isPinned(hash, s.filename)}
            live={!!entry}
            liveLine={line?.text ?? null}
            liveWaiting={line?.waiting ?? false}
            now={now}
            tags={tagsForSession(s.filename, hash)}
            cleanupDays={cleanupDays}
            pickerOpen={pickerHash === hash && pickerFor?.session.filename === s.filename}
            onOpen={onOpen}
            onOpenChat={onOpenChat}
            onTogglePin={handleTogglePin}
            onAddTag={handleAddTag}
            onRemoveTag={handleRemoveTag}
            onDelete={handleDelete}
          />
        );
      })}
      {/* Footer in the 5b idiom: the range on the left, the progressive-load
          control on the right where the mock puts its pager. Loading stays
          progressive (mounted rows only) rather than paged. */}
      {pageSize !== undefined && (
        <div className="cl-srow-foot">
          <span className="range">
            <b>1–{visible.length}</b> of {sessions.length}
          </span>
          {remaining > 0 && (
            <button
              type="button"
              className="cl-srow-more"
              onClick={() => setShown(n => n + (pageSize ?? sessions.length))}
            >
              Show more · {remaining} remaining
            </button>
          )}
        </div>
      )}
      {pickerFor && (
        <TagPicker
          anchorRect={pickerFor.rect}
          allTags={tagsIn(pickerHash)}
          selected={tagsForSession(pickerFor.session.filename, pickerHash)}
          onToggle={name => toggleTagOnSession(pickerFor.session.filename, name, pickerHash)}
          onClose={() => setPickerFor(null)}
        />
      )}
      {deleteFor && (
        <DeleteSessionDialog
          hash={deleteFor.worktree?.project.hash ?? projectHash}
          sessionFilename={deleteFor.filename}
          title={sessionTitle(deleteFor)}
          onCancel={() => setDeleteFor(null)}
          onDeleted={() => setDeleteFor(null)}
        />
      )}
    </div>
  );
}
