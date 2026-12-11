import { lazy, Suspense, useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import LiveMonitor from './LiveMonitor';
import {
  useAllSkills,
  useCostSummary,
  useGlobalAgents,
  useGlobalMcp,
  useGlobalSkills,
  useMemoryProjects,
  useProjectAgents,
} from '../hooks/useIPC';
import { usePinnedProjects } from '../hooks/usePinnedProjects';
import { usePinnedSessions } from '../hooks/usePinnedSessions';
import { View } from '../components/project/types';
import { reportViewOpened } from '../lib/telemetry';
import { NOTEBOOK_ENABLED, STUDIO_ENABLED } from '../lib/features';
import { NotebookView } from '../components/project/notebook/NotebookView';
import { SearchView } from '../components/project/search/SearchView';
import { ExchangeView } from '../components/project/exchange/ExchangeView';
import { DeleteProjectDialog } from '../components/project/shared/DeleteProjectDialog';
import { BetaTag } from '../components/project/shared/BetaTag';
import {
  SearchPopover,
  LensTriggerIcon,
  type SearchAnchorAlign,
  type SearchMode,
  type SearchSession,
} from '../components/project/shared/SearchPopover';
import { searchTriggerProps } from '../components/project/shared/searchTrigger';
import type { ProjectCost } from '../types';

// ─── Shared
import { ErrorBoundary } from '../components/ErrorBoundary';
import {
  GlobalClaudeMdView,
  ProjectClaudeMdView,
} from '../components/project/claudemd/GlobalClaudeMdView';
// ─── Skills
import { GlobalSkillsView } from '../components/project/skills/GlobalSkillsView';
import { SkillDetailView } from '../components/project/skills/SkillDetailView';
import { CreateSkillPage } from '../components/project/skills/CreateSkillPage';
// ─── Agents
import { GlobalAgentsView } from '../components/project/agents/GlobalAgentsView';
import { AgentDetailView } from '../components/project/agents/AgentDetailView';
import { CreateAgentPage } from '../components/project/agents/CreateAgentPage';
// ─── MCP
import { GlobalMcpView } from '../components/project/mcp/GlobalMcpView';
import { McpServerDetailView } from '../components/project/mcp/McpServerDetailView';
// ─── Plugins
import { PluginsView } from '../components/project/plugins/PluginsView';
import { StudioLibraryView } from '../components/project/studio/StudioLibraryView';
import { CreateBlueprintPage } from '../components/project/studio/CreateBlueprintPage';
// ─── Agents Live
import { AgentsLiveView } from '../components/project/agents-live/AgentsLiveView';
import { MonitorView } from '../components/project/monitor/MonitorView';
// ─── Chat
import { ChatView } from '../components/project/chat/ChatView';
import { LiveChatView } from '../components/project/chat/LiveChatView';
import { TerminalHost } from '../components/project/terminal/TerminalHost';
import { ParkedTerminals } from '../components/project/terminal/ParkedTerminals';
import { SessionTabs } from '../components/project/terminal/SessionTabs';
import { TabAttentionProvider } from '../components/project/terminal/TabAttentionProvider';
import { StatusMirror } from '../components/project/terminal/StatusMirror';
import { useTerminalNav } from '../components/project/terminal/use-terminal-nav';
import {
  exitViewFor,
  parkTargetFor,
  type TerminalInstance,
} from '../components/project/terminal/terminal-instances';
// ─── Memory
import { MemoryTopicView } from '../components/project/memory/MemoryTopicView';
import { OpenFileHistoryTurn } from '../components/project/files/file-history-navigation';
import { PlanDetailView } from '../components/project/plans/PlanDetailView';
import { WorkflowRunDetailView } from '../components/project/workflows/WorkflowRunDetailView';
import { TeamDetailView } from '../components/project/teams/TeamDetailView';
// ─── Analytics / AI
import { AnalyticsView } from '../components/project/analytics/AnalyticsView';
import { AiAssistantView } from '../components/project/ai-assistant/AiAssistantView';
// ─── Editorial core
import {
  ProjectView,
  type ProjectSection,
} from '../components/project/overview/ProjectOverviewContent';
import { GlobalHomeView } from '../components/project/overview/GlobalHomeView';
import { DuplicateProjectsView } from '../components/project/overview/DuplicateProjectsNotice';
import { ProjectRail } from '../components/project/overview/ProjectRail';
import { provisionalProjectHash } from '../components/project/shared/projectHash';
import { SettingsView, SettingsGearIcon } from '../components/project/settings/SettingsView';
import { RemoteView } from '../components/project/remote/RemoteView';
import { NotificationToaster } from '../components/NotificationToaster';

const BlueprintEditorView = lazy(() =>
  import('../components/project/studio/BlueprintEditorView').then(module => ({
    default: module.BlueprintEditorView,
  }))
);

type Project = { hash: string; realPath: string };

// View types that render inside the editorial chrome (top bar + subtabs)
const CORE_PROJECT_VIEWS = [
  'overview',
  'sessions',
  'project-memory',
  'project-skills',
  'project-agents',
  'project-mcp',
  'agents-live',
  'project-tasks',
  'project-plans',
  'project-workflows',
  'project-teams',
  'project-config',
  'project-files',
];

function sectionFromView(v: View): ProjectSection {
  switch (v.type) {
    case 'sessions':
      return 'sessions';
    case 'project-memory':
      return 'memory';
    case 'project-skills':
      return 'skills';
    case 'project-agents':
      return 'agents';
    case 'project-mcp':
      return 'mcp';
    case 'agents-live':
      return 'live-agents';
    case 'project-tasks':
      return 'tasks';
    case 'project-plans':
      return 'plans';
    case 'project-workflows':
      return 'workflows';
    case 'project-teams':
      return 'teams';
    case 'project-config':
      return 'config';
    case 'project-files':
      return 'files';
    default:
      return 'overview';
  }
}

// Re-point a view at the same project under its real identity. Views carry
// their own copy of the project, so swapping only `selected` would leave a
// subtab reading the provisional hash.
function reprojectView(v: View, project: Project): View {
  if (!('project' in v) || !v.project || v.project.realPath !== project.realPath) return v;
  if (v.project.hash === project.hash) return v;
  // Spreading a discriminated union widens `type` to the union of literals, so
  // TS can't see this stays the same variant; the discriminant is untouched.
  return { ...v, project } as View;
}

function viewForSection(section: ProjectSection, project: Project): View {
  switch (section) {
    case 'sessions':
      return { type: 'sessions', project };
    case 'memory':
      return { type: 'project-memory', project };
    case 'skills':
      return { type: 'project-skills', project };
    case 'agents':
      return { type: 'project-agents', project };
    case 'mcp':
      return { type: 'project-mcp', project };
    case 'live-agents':
      return { type: 'agents-live', project };
    case 'tasks':
      return { type: 'project-tasks', project };
    case 'plans':
      return { type: 'project-plans', project };
    case 'workflows':
      return { type: 'project-workflows', project };
    case 'teams':
      return { type: 'project-teams', project };
    case 'config':
      return { type: 'project-config', project };
    case 'files':
      return { type: 'project-files', project };
    default:
      return { type: 'overview' };
  }
}

export default function ProjectOverview() {
  const [selectedRaw, setSelected] = useState<Project | null>(null);
  const [scope, setScope] = useState<'global' | 'project'>('global');
  // Navigation and the embedded terminals it keeps alive are one state: going to
  // a terminal finds the instance already running that session or starts one,
  // leaving drops the one on screen unless it was parked (terminal-instances.ts).
  const nav = useTerminalNav({ type: 'global-home' });
  const viewRaw = nav.state.view;
  const setView = nav.navigate;
  const [projectToDelete, setProjectToDelete] = useState<Project | null>(null);

  const { data: projects } = useMemoryProjects();

  // A project opened from a live session that had not written a transcript yet
  // carries a provisional hash (see `provisionalProjectHash`). The moment
  // Claude Code creates its folder, the watcher refreshes this list with the
  // authoritative entry — matched by `realPath`, the field the registry gives
  // us verbatim — so read through to it instead of staying pinned to a key that
  // points nowhere. Derived rather than synced into state: the swap has to be
  // visible on the render that first sees the real entry, and a setState in an
  // effect would only re-render into it a beat later.
  const selected = useMemo(() => {
    if (!selectedRaw || !projects) return selectedRaw;
    const real = projects.find(p => p.realPath === selectedRaw.realPath);
    return real && real.hash !== selectedRaw.hash ? real : selectedRaw;
  }, [selectedRaw, projects]);
  // Views hold their own copy of the project, so the same swap has to reach the
  // open subtab — otherwise it would keep querying the provisional hash.
  const view = useMemo(
    () => (selected ? reprojectView(viewRaw, selected) : viewRaw),
    [viewRaw, selected]
  );

  // Anonymous: report which section is opened (view type only — no project,
  // session, or path data). Deduped per app run inside reportViewOpened.
  useEffect(() => {
    reportViewOpened(view.type);
  }, [view.type]);

  const { data: costSummary } = useCostSummary();
  const { data: globalSkills = [] } = useGlobalSkills();
  const { data: scopedSkills = [] } = useAllSkills(selected?.realPath ?? null);
  const { data: globalAgents = [] } = useGlobalAgents();
  const { data: projectAgents = [] } = useProjectAgents(selected?.realPath ?? null);
  const { data: mcpData } = useGlobalMcp();
  const { pinned, togglePin } = usePinnedProjects();
  const { isPinned: isSessionPinned, togglePin: toggleSessionPin } = usePinnedSessions();

  // ─── Unified search popover ───
  const lensBtnRef = useRef<HTMLButtonElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchMode, setSearchMode] = useState<SearchMode>('global');
  const [searchAnchorAlign, setSearchAnchorAlign] = useState<SearchAnchorAlign>('right');
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
  // Which button the popover is currently anchored to, so a second click on
  // that same trigger closes it while a click on another one re-anchors it
  // (the rail header and the hero project name are both on screen at once).
  const searchTriggerRef = useRef<HTMLElement | null>(null);
  const [searchSessions, setSearchSessions] = useState<SearchSession[]>([]);
  const [searchSessionsLoading, setSearchSessionsLoading] = useState(false);
  // Stable identities: the ⌘F/⌘P key handler below lists openGlobalSearch as a
  // dependency, so a fresh closure each render would re-bind the listener on
  // every render.
  const openSearch = useCallback(
    (mode: SearchMode, anchor: HTMLElement | null, align: SearchAnchorAlign) => {
      searchTriggerRef.current = anchor;
      setSearchMode(mode);
      setSearchAnchorAlign(align);
      setAnchorRect(anchor?.getBoundingClientRect() ?? null);
      setSearchOpen(true);
    },
    []
  );
  const openGlobalSearch = useCallback(() => {
    openSearch('global', lensBtnRef.current, 'right');
  }, [openSearch]);
  const closeSearch = useCallback(() => {
    searchTriggerRef.current = null;
    setSearchOpen(false);
  }, []);
  // Same trigger + same mode → close; anything else opens (or re-anchors).
  const toggleProjectSearch = useCallback(
    (anchor: HTMLElement) => {
      if (searchOpen && searchMode === 'projects' && searchTriggerRef.current === anchor) {
        closeSearch();
        return;
      }
      openSearch('projects', anchor, 'left');
    },
    [closeSearch, openSearch, searchMode, searchOpen]
  );

  const costByHash = useMemo(() => {
    const m = new Map<string, ProjectCost>();
    for (const c of (costSummary as ProjectCost[] | undefined) ?? []) m.set(c.project, c);
    return m;
  }, [costSummary]);

  const searchSkills = selected ? scopedSkills : globalSkills;
  const searchAgents = useMemo(() => {
    if (!selected) return globalAgents;
    const seen = new Map<string, (typeof globalAgents)[number]>();
    for (const agent of [...projectAgents, ...globalAgents]) {
      if (!seen.has(agent.name)) seen.set(agent.name, agent);
    }
    return [...seen.values()];
  }, [globalAgents, projectAgents, selected]);
  const searchMcpServers = useMemo(
    () => [...(mcpData?.cloudServers ?? []), ...(mcpData?.localServers ?? [])],
    [mcpData]
  );

  // Clear the loading flag whenever the global search is closed (render-time
  // adjustment; the async loader below owns the flag while it's open).
  if (!searchOpen && searchSessionsLoading) setSearchSessionsLoading(false);

  useEffect(() => {
    const projectsForSearch = projects ?? [];
    if (!searchOpen || searchMode !== 'global' || projectsForSearch.length === 0) {
      return;
    }

    let cancelled = false;
    async function loadSessions() {
      setSearchSessionsLoading(true);
      try {
        const rows = await Promise.all(
          projectsForSearch.map(async project => {
            try {
              const result = await window.electronAPI.sessions.listByProject(project.hash);
              if (result.error || !result.data) return [] as SearchSession[];
              return result.data.map(session => ({ project, session }));
            } catch {
              return [] as SearchSession[];
            }
          })
        );
        if (!cancelled) {
          setSearchSessions(
            rows
              .flat()
              .sort(
                (a, b) => new Date(b.session.date).getTime() - new Date(a.session.date).getTime()
              )
          );
        }
      } finally {
        if (!cancelled) setSearchSessionsLoading(false);
      }
    }

    loadSessions();
    return () => {
      cancelled = true;
    };
  }, [projects, searchMode, searchOpen]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const meta = e.metaKey || e.ctrlKey;
      if (meta && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        if (searchOpen && searchMode === 'global') closeSearch();
        else openGlobalSearch();
      } else if (meta && e.key.toLowerCase() === 'p' && selected) {
        e.preventDefault();
        togglePin(selected.hash);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [searchMode, searchOpen, selected, togglePin, openGlobalSearch, closeSearch]);

  function selectProject(p: Project) {
    setSelected(p);
    setScope('project');
    // Preserve the current section when switching project from within a core
    // project view (e.g. agents → agents of the newly selected project).
    setView(prev =>
      CORE_PROJECT_VIEWS.includes(prev.type)
        ? viewForSection(sectionFromView(prev), p)
        : { type: 'overview' }
    );
  }

  function goGlobal() {
    setScope('global');
    setView({ type: 'global-home' });
  }

  function goProjectScope() {
    if (selected) {
      setScope('project');
      setView({ type: 'overview' });
    } else if (projects && projects.length > 0) {
      selectProject(projects[0]);
    }
  }

  function goLiveAgents() {
    setScope('global');
    setView({ type: 'agents-live' });
  }

  function goMonitor() {
    setScope('global');
    setView({ type: 'monitor' });
  }

  function goStudio() {
    setScope('global');
    setView({ type: 'studio' });
  }

  // "Open session" from a notification toast: deep-link straight into the exact
  // session (the unified Terminal↔Lens view, defaulting to read-only Lens — the
  // same teleport as Mission Control), mirroring SearchPopover's onSelectSession.
  // Resolve the project by its working dir; fall back to a provisional hash
  // when it isn't in the cache yet (the previous inline `/`→`-` replace left a
  // Windows cwd full of backslashes, which the main process rejects outright).
  // Without a session id, fall back to the project's sessions list.
  function openSessionFromNotification(cwd: string, sessionId: string) {
    const project = projects?.find(p => p.realPath === cwd) ?? {
      hash: provisionalProjectHash(cwd),
      realPath: cwd,
    };
    setSelected(project);
    setScope('project');
    setView(
      sessionId
        ? { type: 'terminal', project, resumeSessionId: sessionId }
        : { type: 'sessions', project }
    );
  }

  // The dialog runs the purge (it owns the plan the user approves); what is left
  // here is leaving a project that no longer has any state to show.
  function handleDeleted(p: Project) {
    if (selected?.hash === p.hash) {
      setSelected(null);
      goGlobal();
    }
    setProjectToDelete(null);
  }

  // The editorial chrome shows `selected`, not the view's own project. A terminal
  // can belong to another project than the one selected (a parked session, one
  // opened from Monitor), so leaving it for a project page selects that project
  // first — otherwise Back would land on the wrong project's list, or none.
  const syncScopeTo = useCallback((next: View) => {
    if (!CORE_PROJECT_VIEWS.includes(next.type) || !('project' in next) || !next.project) return;
    setSelected(next.project);
    setScope('project');
  }, []);
  const { park: parkCurrent, close: closeInstance, restore: restoreInstance } = nav;
  const leaveTerminal = useCallback(
    (inst: TerminalInstance) => {
      syncScopeTo(exitViewFor(inst.view));
      closeInstance(inst.id);
    },
    [syncScopeTo, closeInstance]
  );
  const parkTerminal = useCallback(
    (inst: TerminalInstance) => {
      syncScopeTo(parkTargetFor(inst.view));
      parkCurrent();
    },
    [syncScopeTo, parkCurrent]
  );
  const realProject = useCallback(
    (p: Project) => projects?.find(x => x.realPath === p.realPath) ?? p,
    [projects]
  );
  const openSessionFromTerminal = useCallback(
    (inst: TerminalInstance, resumeSessionId: string) =>
      setView({
        type: 'terminal',
        project: realProject(inst.view.project),
        resumeSessionId,
        // The way back belongs to how this view was entered, not to which
        // session it currently shows: hopping to another session still
        // returns to the results / the topic that led here.
        from: inst.view.from,
        searchQuery: inst.view.searchQuery,
        memoryTopic: inst.view.memoryTopic,
        historyFile: inst.view.historyFile,
        exchange: inst.view.exchange,
        sessionsProject: inst.view.sessionsProject,
      }),
    [setView, realProject]
  );
  const openExchangeFromTerminal = useCallback(
    (inst: TerminalInstance, entry: { sessionId: string; msgId: string }) =>
      setView({ type: 'exchange', project: realProject(inst.view.project), ...entry }),
    [setView, realProject]
  );
  const { instances, currentId } = nav.state;
  const parkedInstances = useMemo(
    () => instances.filter(i => i.id !== currentId),
    [instances, currentId]
  );
  const parkedChips = (
    <ParkedTerminals
      instances={parkedInstances}
      onRestore={restoreInstance}
      onClose={closeInstance}
    />
  );
  // A tab's ✕ ends its session (the reducer brings the neighbour on screen);
  // the last one leaves for where it was opened from, as Back did.
  const { closeTab: closeTabInNav, openNew: openNewTab } = nav;
  const closeTab = useCallback(
    (id: string) => {
      const only = instances.length === 1 ? instances[0] : undefined;
      if (only?.id === id && id === currentId) return leaveTerminal(only);
      closeTabInNav(id);
    },
    [instances, currentId, leaveTerminal, closeTabInNav]
  );
  const sessionTabs = (
    <SessionTabs
      instances={instances}
      currentId={currentId}
      onSelect={restoreInstance}
      onClose={closeTab}
      onNew={openNewTab}
    />
  );
  const terminals = (
    <TerminalHost
      instances={instances}
      currentId={currentId}
      projects={projects}
      tabs={sessionTabs}
      onBack={leaveTerminal}
      onPark={parkTerminal}
      onReport={nav.report}
      onOpenSession={openSessionFromTerminal}
      onOpenExchange={openExchangeFromTerminal}
    />
  );

  const isGlobalHome = view.type === 'global-home';
  const isCoreProject = CORE_PROJECT_VIEWS.includes(view.type);
  const isGlobalLiveAgents = view.type === 'agents-live' && !view.project;
  const isStudio = STUDIO_ENABLED && view.type === 'studio';
  const isMonitor = view.type === 'monitor';
  const isEditorialCore =
    isGlobalHome || isCoreProject || isGlobalLiveAgents || isStudio || isMonitor;

  // Spike B (motion.dev): identity of the currently-visible editorial-core
  // surface — drives the AnimatePresence crossfade keying below. Changes only on
  // scope switches (global-home / live-agents / project), so navigating between
  // those scopes fades. Deliberately NOT keyed by the project subtab: switching
  // sections within a project keeps the same key, so ProjectView is not remounted
  // (scroll/internal state survive) and the subtab swap is instant, not a fade.
  const mainKey = isGlobalHome
    ? 'global-home'
    : isGlobalLiveAgents
      ? 'global-live-agents'
      : isMonitor
        ? 'monitor'
        : isStudio
          ? 'studio'
          : selected
            ? `project:${selected.hash}`
            : 'empty';

  // ─── Deep views (full-screen, not yet migrated to the editorial theme) ───
  function renderDeepView() {
    switch (view.type) {
      case 'global-claudemd':
        return <GlobalClaudeMdView onBack={goGlobal} />;
      case 'global-skills':
        return (
          <GlobalSkillsView
            onBack={goGlobal}
            onSelectSkill={skill => setView({ type: 'skill-detail', skill })}
            onCreate={() => setView({ type: 'skill-create' })}
          />
        );
      case 'skill-detail':
        return (
          <SkillDetailView
            skill={view.skill}
            project={selected ?? undefined}
            readOnly={view.skill.scope === 'plugin'}
            onBack={() =>
              selected
                ? setView({ type: 'project-skills', project: selected })
                : setView({ type: 'global-skills' })
            }
          />
        );
      case 'skill-create':
        return (
          <CreateSkillPage
            project={view.project}
            onBack={() =>
              view.project
                ? setView({ type: 'project-skills', project: view.project })
                : setView({ type: 'global-skills' })
            }
            onSaved={() =>
              view.project
                ? setView({ type: 'project-skills', project: view.project })
                : setView({ type: 'global-skills' })
            }
          />
        );
      case 'global-agents':
        return (
          <GlobalAgentsView
            onBack={goGlobal}
            onSelectAgent={agent => setView({ type: 'agent-detail', agent })}
            onCreate={() => setView({ type: 'agent-create' })}
          />
        );
      case 'agent-detail':
        return (
          <AgentDetailView
            agent={view.agent}
            project={selected ?? undefined}
            onBack={() =>
              scope === 'project' && selected
                ? setView({ type: 'project-agents', project: selected })
                : setView({ type: 'global-agents' })
            }
            onNavigateLive={
              selected ? () => setView({ type: 'agents-live', project: selected }) : undefined
            }
          />
        );
      case 'agent-create':
        return (
          <CreateAgentPage
            project={view.project}
            onBack={() =>
              view.project
                ? setView({ type: 'project-agents', project: view.project })
                : setView({ type: 'global-agents' })
            }
            onSaved={() =>
              view.project
                ? setView({ type: 'project-agents', project: view.project })
                : setView({ type: 'global-agents' })
            }
          />
        );
      case 'global-mcp':
        return (
          <GlobalMcpView
            onBack={goGlobal}
            onSelectServer={server =>
              setView({
                type: 'mcp-detail',
                server,
                totalProjects: server.enabledInProjects + server.disabledInProjects,
              })
            }
          />
        );
      case 'mcp-detail':
        return (
          <McpServerDetailView
            server={view.server}
            totalProjects={view.totalProjects}
            onBack={() => setView({ type: 'global-mcp' })}
            onSelectProject={selectProject}
          />
        );
      case 'plugins':
        return <PluginsView onBack={goGlobal} />;
      case 'studio-create':
        return (
          <CreateBlueprintPage
            onBack={() => setView({ type: 'studio' })}
            onSaved={name => setView({ type: 'studio-blueprint', name })}
          />
        );
      case 'studio-blueprint':
        return (
          <Suspense
            fallback={
              <section className="cl-section">
                <p role="status" style={{ color: 'var(--cl-ink-3)', fontSize: 13 }}>
                  Loading…
                </p>
              </section>
            }
          >
            <BlueprintEditorView
              // Keyed so navigating between blueprints resets the local draft.
              key={`${view.projectPath ?? 'global'}:${view.name}`}
              name={view.name}
              projectPath={view.projectPath}
              onBack={() => setView({ type: 'studio' })}
            />
          </Suspense>
        );
      case 'project-claudemd':
        return (
          <ProjectClaudeMdView layer={view.layer} onBack={() => setView({ type: 'overview' })} />
        );
      case 'chat':
        return (
          <ChatView
            key={view.session.filename}
            project={view.project}
            session={view.session}
            focusMessageUuid={view.focusMessageUuid}
            onBack={() =>
              view.from === 'agents-live'
                ? setView({ type: 'agents-live', project: view.project })
                : view.from === 'search'
                  ? // Back to the results, with the query that produced them: a
                    // search is a place you come back to, and re-running it from
                    // an empty field is the one thing a result page must not ask.
                    setView({ type: 'search', query: view.searchQuery ?? '' })
                  : setView({ type: 'sessions', project: view.project })
            }
            onOpenSkill={skill => setView({ type: 'skill-detail', skill })}
            onOpenAgent={agent => setView({ type: 'agent-detail', agent })}
          />
        );
      case 'search':
        return (
          <SearchView
            initialQuery={view.query}
            scope={view.scope}
            onBack={() =>
              view.scope
                ? setView({ type: 'sessions', project: view.scope })
                : setView({ type: 'global-home' })
            }
            // A hit opens inside Mission Control, not in a standalone ChatView:
            // the rail is where this session's agents, skills and questions are
            // listed, and the bare transcript no longer carries any of them.
            // SearchView still resolves the real SessionSummary and refuses a
            // session that is gone — only the destination changed.
            onOpenHit={(project, session, messageUuid) =>
              setView({
                type: 'terminal',
                project,
                resumeSessionId: session.filename.replace(/\.jsonl$/, ''),
                from: 'search',
                searchQuery: view.query,
                focusMessageUuid: messageUuid,
              })
            }
          />
        );
      case 'new-chat':
        return (
          <LiveChatView
            // Keyed so switching between "new chat" and a resumed session (or
            // between two resumed sessions) resets the live state.
            key={view.resumeSession?.filename ?? 'new'}
            project={view.project}
            resumeSession={view.resumeSession}
            onOpenChat={session => setView({ ...view, resumeSession: session })}
            onBack={() =>
              setView({ type: 'sessions', project: view.sessionsProject ?? view.project })
            }
          />
        );
      // 'terminal' renders in TerminalHost, outside this switch: a terminal has
      // to outlive the view it is on to be parked.
      case 'exchange':
        return (
          <ExchangeView
            key={`${view.sessionId}/${view.msgId}`}
            project={view.project}
            sessionId={view.sessionId}
            msgId={view.msgId}
            onBack={() =>
              setView({ type: 'terminal', project: view.project, resumeSessionId: view.sessionId })
            }
            // A turn opens inside Mission Control, like a search hit: the view
            // resolves the real SessionSummary first and refuses a session that
            // is gone. The exchange rides along so Back returns here.
            onOpenTurn={(project, session, messageUuid) =>
              setView({
                type: 'terminal',
                project,
                resumeSessionId: session.filename.replace(/\.jsonl$/, ''),
                from: 'exchange',
                exchange: { project: view.project, sessionId: view.sessionId, msgId: view.msgId },
                focusMessageUuid: messageUuid,
              })
            }
          />
        );
      case 'memory-topic':
        return (
          <MemoryTopicView
            topic={view.topic}
            content={view.content}
            hash={view.hash}
            projectRoot={selected?.hash === view.hash ? selected.realPath : undefined}
            onBack={() =>
              selected ? setView({ type: 'project-memory', project: selected }) : goGlobal()
            }
            onOpenSession={
              selected
                ? session =>
                    setView({
                      type: 'terminal',
                      project: selected,
                      resumeSessionId: session.filename.replace(/\.jsonl$/, ''),
                      from: 'memory-topic',
                      memoryTopic: { topic: view.topic, content: view.content, hash: view.hash },
                    })
                : undefined
            }
            onOpenTopic={(topic, content) =>
              setView({ type: 'memory-topic', topic, content, hash: view.hash })
            }
          />
        );
      case 'plan-detail':
        return (
          <PlanDetailView
            plan={view.plan}
            project={view.project}
            onBack={() => setView({ type: 'project-plans', project: view.project })}
          />
        );
      case 'workflow-detail':
        return (
          <WorkflowRunDetailView
            project={view.project}
            sessionId={view.sessionId}
            runId={view.runId}
            onBack={() => setView({ type: 'project-workflows', project: view.project })}
          />
        );
      case 'team-detail':
        return (
          <TeamDetailView
            project={view.project}
            teamName={view.teamName}
            onBack={() => setView({ type: 'project-teams', project: view.project })}
            onOpenChat={s =>
              setView({
                type: 'terminal',
                project: view.project,
                resumeSessionId: s.filename.replace(/\.jsonl$/, ''),
              })
            }
          />
        );
      case 'analytics':
        return (
          <AnalyticsView project={view.project} onBack={() => setView({ type: 'overview' })} />
        );
      case 'ai-assistant':
        return (
          <AiAssistantView project={view.project} onBack={() => setView({ type: 'overview' })} />
        );
      case 'live-monitor':
        return <LiveMonitor project={view.project} onBack={() => setView({ type: 'overview' })} />;
      // `agents-live` (project & global) is rendered inside the editorial chrome below.
      case 'duplicates':
        return <DuplicateProjectsView onBack={goGlobal} />;
      case 'settings':
        return <SettingsView onBack={goGlobal} />;
      case 'remote':
        return <RemoteView onBack={goGlobal} />;
      case 'notebook':
        return NOTEBOOK_ENABLED ? <NotebookView onBack={goGlobal} /> : null;
      default:
        return null;
    }
  }

  // Deep views take over the full surface (preserve their existing chrome).
  // A boundary keyed by the view isolates a sub-view crash and auto-clears it on
  // navigation, instead of bubbling to the app-level boundary and resetting all state.
  if (!isEditorialCore) {
    return (
      <TabAttentionProvider instances={instances} currentId={currentId}>
        {view.type !== 'terminal' && (
          <div className="cl-app">
            <div style={{ flex: 1, overflow: 'hidden' }}>
              <ErrorBoundary key={JSON.stringify(view)}>{renderDeepView()}</ErrorBoundary>
            </div>
            {projectToDelete && (
              <DeleteProjectDialog
                project={projectToDelete}
                onConfirm={() => handleDeleted(projectToDelete)}
                onCancel={() => setProjectToDelete(null)}
              />
            )}
          </div>
        )}
        {terminals}
        <StatusMirror instances={instances} onRestore={restoreInstance} />
      </TabAttentionProvider>
    );
  }

  const editorial = (
    <div className="cl-app">
      {/* ─── Top bar ─────────────────────────────────────── */}
      <header className="cl-bar">
        <button
          className="cl-brand"
          type="button"
          onClick={goGlobal}
          style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
        >
          <img className="cl-brand-mark" src="./brand-mark.png" alt="" />
          <span>
            Claude<span style={{ opacity: 0.55 }}>Lens</span>
          </span>
        </button>

        <nav className="cl-scope">
          <button className={isGlobalHome ? 'on' : ''} onClick={goGlobal}>
            Global
          </button>
          <button
            className={scope === 'project' && !isGlobalLiveAgents ? 'on' : ''}
            onClick={goProjectScope}
          >
            Project
          </button>
          <button
            className={view.type === 'agents-live' && !view.project ? 'on' : ''}
            onClick={goLiveAgents}
          >
            Agent View
          </button>
          <button className={isMonitor ? 'on' : ''} onClick={goMonitor}>
            Monitor
          </button>
          <button
            className={view.type === 'remote' ? 'on' : ''}
            onClick={() => setView({ type: 'remote' })}
          >
            Remote
            <BetaTag />
          </button>
          {NOTEBOOK_ENABLED && (
            <button
              className={view.type === 'notebook' ? 'on' : ''}
              onClick={() => setView({ type: 'notebook' })}
            >
              Notebook
              <BetaTag />
            </button>
          )}
          {STUDIO_ENABLED && (
            <button className={isStudio ? 'on' : ''} onClick={goStudio}>
              Agent Studio
            </button>
          )}
        </nav>

        {/* The free cell of the bar: the sessions kept running in the background. */}
        <div className="cl-bar-parked">{parkedChips}</div>

        <div className="cl-bar-right">
          <button
            ref={lensBtnRef}
            type="button"
            {...searchTriggerProps}
            className={`cl-lens-btn${searchOpen && searchMode === 'global' ? ' on' : ''}`}
            onClick={() =>
              searchOpen && searchMode === 'global' ? closeSearch() : openGlobalSearch()
            }
            aria-label="Search"
            title="Search"
          >
            <LensTriggerIcon />
            <span className="ph">Search projects, sessions…</span>
            <span className="kbd">⌘F</span>
          </button>
          <button
            className="cl-theme-toggle"
            type="button"
            onClick={() => setView({ type: 'settings' })}
            title="Settings"
            aria-label="Settings"
          >
            <SettingsGearIcon />
          </button>
        </div>
      </header>

      {/* ─── Shell: project rail + main ──────────────────── */}
      {/* The rail (design 5a) replaced the horizontal subtab bar, so the app
       * body below the top bar is a row: rail (project scope only) + the scroll
       * area, which stays `.cl-main`. */}
      <div className="cl-shell">
        {scope === 'project' && selected && (
          <ProjectRail
            project={selected}
            active={sectionFromView(view)}
            onNavigate={setView}
            onToggleProjectSearch={toggleProjectSearch}
          />
        )}

        {/* Spike B (motion.dev): crossfade between editorial-core views. The
         * motion.div is keyed by the visible content (scope + project + section)
         * so navigating Global ↔ Project ↔ Agent View, and switching project
         * sections, fades the old surface out and the new one in. mode="wait"
         * sequences exit→enter for a clean full-surface swap. */}
        <div className="cl-main">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={mainKey}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.16, ease: 'easeOut' }}
              /* flex column so a child view can fill the scroll viewport via
                 flex-grow (e.g. the Agent View, whose dispatch bar pins to the
                 bottom); non-growing views stay content-height as before. */
              style={{ minHeight: '100%', display: 'flex', flexDirection: 'column' }}
            >
              <ErrorBoundary
                key={scope === 'project' ? `project:${selected?.hash ?? 'none'}` : view.type}
              >
                {isGlobalHome ? (
                  <GlobalHomeView onNavigate={setView} onSelectProject={selectProject} />
                ) : isGlobalLiveAgents ? (
                  <AgentsLiveView
                    embedded
                    onBack={goGlobal}
                    onOpenSession={(project, session, bg) =>
                      setView({
                        type: 'terminal',
                        project,
                        resumeSessionId: session.filename.replace(/\.jsonl$/, ''),
                        attachJobId: bg?.alive ? bg.jobId : undefined,
                        from: 'agents-live',
                      })
                    }
                  />
                ) : isMonitor ? (
                  <MonitorView
                    embedded
                    onBack={goGlobal}
                    onOpenSession={(project, sessionId) =>
                      setView({ type: 'terminal', project, resumeSessionId: sessionId })
                    }
                    onOpenAgents={goLiveAgents}
                  />
                ) : isStudio ? (
                  <StudioLibraryView
                    embedded
                    onBack={goGlobal}
                    onCreate={() => setView({ type: 'studio-create' })}
                    onOpenBlueprint={(name, projectPath) =>
                      setView({ type: 'studio-blueprint', name, projectPath })
                    }
                  />
                ) : selected ? (
                  <ProjectView
                    key={selected.hash}
                    project={selected}
                    section={sectionFromView(view)}
                    historyFile={view.type === 'project-files' ? view.historyFile : undefined}
                    onNavigate={setView}
                    onToggleProjectSearch={toggleProjectSearch}
                    onDeleteProject={setProjectToDelete}
                  />
                ) : null}
              </ErrorBoundary>
            </motion.div>
          </AnimatePresence>
        </div>
      </div>

      {projectToDelete && (
        <DeleteProjectDialog
          project={projectToDelete}
          onConfirm={() => handleDeleted(projectToDelete)}
          onCancel={() => setProjectToDelete(null)}
        />
      )}

      <SearchPopover
        open={searchOpen}
        mode={searchMode}
        anchorRect={anchorRect}
        anchorAlign={searchAnchorAlign}
        projects={projects ?? []}
        costByHash={costByHash}
        currentHash={selected?.hash ?? null}
        pinned={pinned}
        skills={searchSkills}
        agents={searchAgents}
        mcpServers={searchMcpServers}
        mcpTotalProjects={mcpData?.totalProjects ?? projects?.length ?? 0}
        sessions={searchSessions}
        sessionsLoading={searchSessionsLoading}
        pinnedSessions={isSessionPinned}
        onTogglePin={togglePin}
        onToggleSessionPin={toggleSessionPin}
        onSelectProject={selectProject}
        onSelectSkill={skill => setView({ type: 'skill-detail', skill })}
        onSelectAgent={agent => setView({ type: 'agent-detail', agent })}
        onSelectMcp={server =>
          setView({
            type: 'mcp-detail',
            server,
            totalProjects: server.enabledInProjects + server.disabledInProjects,
          })
        }
        onSearchConversations={q =>
          // Scoped to the open project when there is one — that is the history
          // the person is standing in — and the results page can widen it.
          setView({ type: 'search', query: q, scope: selected ?? undefined })
        }
        onSelectSession={(project, session) => {
          setSelected(project);
          setScope('project');
          setView({
            type: 'terminal',
            project,
            resumeSessionId: session.filename.replace(/\.jsonl$/, ''),
          });
        }}
        onDeleteCurrent={setProjectToDelete}
        onClose={closeSearch}
      />

      <NotificationToaster
        onOpenSession={(cwd, sessionId) => openSessionFromNotification(cwd, sessionId)}
      />
    </div>
  );
  // TerminalHost sits at the same place in both branches, so crossing from a
  // deep view to the editorial chrome never remounts it (which would kill every
  // parked session).
  return (
    <TabAttentionProvider instances={instances} currentId={currentId}>
      <OpenFileHistoryTurn.Provider
        value={(hash, session, messageUuid, rel) => {
          const project = selected?.hash === hash ? selected : projects?.find(p => p.hash === hash);
          if (!project) return;
          setSelected(project);
          setScope('project');
          const memoryTopic =
            view.type === 'memory-topic'
              ? { topic: view.topic, content: view.content, hash: view.hash }
              : undefined;
          setView({
            type: 'terminal',
            project,
            resumeSessionId: session.filename.replace(/\.jsonl$/, ''),
            from: memoryTopic ? 'memory-topic' : rel ? 'project-files' : undefined,
            historyFile: rel,
            memoryTopic,
            focusMessageUuid: messageUuid,
          });
        }}
      >
        {editorial}
        {terminals}
      </OpenFileHistoryTurn.Provider>
      <StatusMirror instances={instances} onRestore={restoreInstance} />
    </TabAttentionProvider>
  );
}
