import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TopBar } from '../shared/TopBar';
import { CloseOverlayButton } from '../shared/CloseOverlayButton';
import { MissionRail } from '../terminal/MissionRail';
import { RailToggle } from '../terminal/TerminalMissionControl';
import { SessionDetailPanel } from '../shared/SessionDetailPanel';
import { relToRoot, settledSessionMarks } from '../files/session-marks';
import { overlayCrumb, type SessionOverlay } from '../shared/session-overlay';
import { buildProcessedMessages, currentModel, toolRunStatus, type ToolGroup } from './utils';
import { pendingToolThought } from './thoughts';
import { LiveInTerminalBadge } from './atoms';
import { ChatComposer } from './ChatComposer';
import { LiveTurn } from './LiveTurn';
import { TranscriptBody } from './TranscriptBody';
import { VaultLinksProvider } from '../../VaultLinks';
import { useLiveChat } from './useLiveChat';
import { useSideQuestions } from './useSideQuestions';
import { SideQuestionCard } from './SideQuestionCard';
import { sessionTitle } from '../utils';
import { useActiveSessions, useSessionList } from '../../../hooks/useIPC';
import type { Agent, SessionSummary, Skill } from '../../../hooks/useIPC';

/** The in-app SDK chat — a Claude Code conversation driven by the Agent SDK
 *  stream, read with the same column as the Lens (`TranscriptBody`, #304).
 *
 *  Two entry points: a brand-new conversation (no `resumeSession`), or
 *  **continuing an existing session** from the session row's "Chat" action —
 *  the transcript is then seeded from disk and the first send resumes the same
 *  `.jsonl`, so the conversation picks up where the terminal (or a previous
 *  in-app chat) left off. If the session is live in a terminal right now the
 *  composer is locked (replying would race the CLI on the same transcript) and
 *  the transcript follows the disk until the terminal session ends.
 *
 *  All conversation state lives in `useLiveChat` — the single owner of the IPC
 *  subscriptions, the in-flight turn and the committed transcript. This view is
 *  the frame: the top bar, the detail opened over the conversation, and the
 *  composer. The column draws the transcript exactly as the Lens does — MIN
 *  folding with its diffs, skills and agents, find, the pill — with the turn
 *  being streamed (`LiveTurn`) under the list, never as a row of it.
 *
 *  What a streamed turn lacks until the session is reread is what the stream
 *  does not carry: a turn's effort and git branch, and skill expansions. The
 *  tool's structured output (diffs, line numbers, published pages) does
 *  arrive, stamped in the main process (`streamedChatMessage`). */
export function LiveChatView({
  project,
  resumeSession,
  onBack,
  onOpenChat,
}: {
  project: { hash: string; realPath: string };
  /** When set, continue this existing session instead of starting a new one. */
  resumeSession?: SessionSummary;
  onBack: () => void;
  onOpenChat?: (session: SessionSummary) => void;
}) {
  const resume = useMemo(
    () =>
      resumeSession
        ? { hash: project.hash, sessionId: resumeSession.filename.replace(/\.jsonl$/, '') }
        : undefined,
    [project.hash, resumeSession]
  );

  // A resumed session may be running in a terminal right now (the registry
  // tracks CLI sessions only, so our own SDK session can never self-lock).
  // While it is: the composer locks — replying here would race the CLI on the
  // same transcript — and the transcript follows the disk so the terminal's
  // conversation flows through this view. The CLI updates its registry file on
  // exit, so the watcher push unlocks the composer by itself.
  const { data: activeSessions = [] } = useActiveSessions();
  const liveInTerminal =
    resume !== undefined && activeSessions.some(a => a.sessionId === resume.sessionId);

  const chat = useLiveChat(project.realPath, resume, liveInTerminal);
  // `/btw` from the composer: asked on this chat's own live session, so it
  // reads the session's prompt cache and leaves the conversation as it is.
  // This view is keyed per session in `ProjectOverview`, so another
  // conversation starts with no thread.
  const sideQuestions = useSideQuestions(chat.sessionId);

  // First prompt titles the view once sent (optimistic bubble included).
  const firstPrompt = useMemo(() => {
    for (const m of chat.displayMessages) {
      if (m.role !== 'user') continue;
      const text = m.content.find(b => b.type === 'text');
      if (text && text.type === 'text') return text.text;
    }
    return '';
  }, [chat.displayMessages]);

  const title = resumeSession
    ? sessionTitle(resumeSession)
    : firstPrompt
      ? firstPrompt.length > 48
        ? `${firstPrompt.slice(0, 48)}…`
        : firstPrompt
      : 'New chat';

  // The model the conversation is currently on — seeds the composer's model
  // picker so a reply defaults to the same model, exactly as a resumed terminal
  // session would. Same answer the control pill prints in `ChatView`, from the
  // same helper: two surfaces naming different models for one chat is worse
  // than either of them being wrong.
  const inheritedModel = useMemo(() => currentModel(chat.displayMessages), [chat.displayMessages]);

  // The running tool's own note, for the in-flight chip. `ToolActivity` carries
  // no id (it is emitted before the call's input has streamed), so the note is
  // matched by tool name against the newest call still awaiting a result.
  // Keyed on the tool NAME, not on the ToolActivity object: that one is
  // re-emitted every `tool_progress` heartbeat with a new `elapsedSeconds`, and
  // the sentence does not change when the clock beside it does — otherwise the
  // whole transcript is walked once a second for a value already known.
  const runningTool = chat.liveTool?.toolName ?? null;
  const liveThought = useMemo(
    () => (runningTool ? pendingToolThought(chat.displayMessages, runningTool) : ''),
    [runningTool, chat.displayMessages]
  );

  // The session's own row, as the session list reads it: the same spend the Lens
  // and the list print. A new chat has none until the SDK writes its transcript;
  // the pill says `—` until then rather than a zero nobody measured.
  const { data: projectSessions } = useSessionList(project.hash);
  const summary = useMemo(() => {
    if (!chat.sessionId) return null;
    const filename = `${chat.sessionId}.jsonl`;
    return (
      projectSessions?.find(s => s.filename === filename) ??
      (resumeSession?.filename === filename ? resumeSession : null)
    );
  }, [chat.sessionId, projectSessions, resumeSession]);

  // A tool, a skill or an agent opened from the transcript covers the
  // conversation — composer included, which stays mounted with its draft.
  const [overlay, setOverlay] = useState<SessionOverlay | null>(null);
  const closeOverlay = useCallback(() => setOverlay(null), []);
  const [railCollapsed, setRailCollapsed] = useState(true);
  const [railWidth, setRailWidth] = useState(432);
  const jumpToMessageRef = useRef<((uuid: string) => boolean) | null>(null);
  const insertPromptRef = useRef<((text: string) => void) | null>(null);
  // What the rail asked of the column while a detail covered it: done once the
  // detail is gone, since a column under `display: none` can neither scroll nor
  // take focus.
  const pendingJump = useRef<string | null>(null);
  const pendingInsert = useRef<string | null>(null);

  useEffect(() => {
    if (overlay) return;
    if (pendingJump.current !== null) jumpToMessageRef.current?.(pendingJump.current);
    if (pendingInsert.current !== null) insertPromptRef.current?.(pendingInsert.current);
    pendingJump.current = null;
    pendingInsert.current = null;
  }, [overlay]);

  // The rail numbers turns over the session it reads from disk, this column
  // over the stream, so a turn is found again by its message, never by number.
  const locateRailMessage = (uuid: string) => {
    if (!overlay) {
      jumpToMessageRef.current?.(uuid);
      return;
    }
    pendingJump.current = uuid;
    closeOverlay();
  };

  // The same rule as the composer's own Playbook: no text goes in mid-turn or
  // while a terminal holds the session. A detail is closed, not a refusal.
  const promptUnavailable = liveInTerminal || chat.streaming;
  const insertRailPrompt = async (text: string) => {
    if (promptUnavailable || !insertPromptRef.current) {
      throw new Error('The chat input is unavailable.');
    }
    if (!overlay) {
      insertPromptRef.current(text);
      return;
    }
    pendingInsert.current = text;
    closeOverlay();
  };
  const openTool = useCallback((group: ToolGroup) => setOverlay({ kind: 'tool', group }), []);
  const openSkill = useCallback((skill: Skill) => setOverlay({ kind: 'skill-def', skill }), []);
  const openAgent = useCallback((agent: Agent) => setOverlay({ kind: 'agent-def', agent }), []);
  const openFile = useCallback(
    (rel: string, history = false) => setOverlay({ kind: 'file', rel, history }),
    []
  );
  const fileOpenerFor = useCallback(
    (path: string, history = false) => {
      const rel = relToRoot(path, project.realPath);
      return rel ? () => openFile(rel, history) : undefined;
    },
    [openFile, project.realPath]
  );

  // An approval request closes the detail: the turn waits on it, and it is
  // answered in the composer, which the detail covers.
  const permId = chat.permRequest?.requestId ?? null;
  const [seenPermId, setSeenPermId] = useState(permId);
  if (permId !== seenPermId) {
    setSeenPermId(permId);
    if (permId !== null) setOverlay(null);
  }

  // The rail's status dot. This chat's session is not in the CLI registry, so
  // the view says it: busy or waiting while a turn runs, idle once a turn has
  // run here (the query stays warm between turns). A resumed chat that has not
  // sent yet, or one a terminal holds, is left to the registry.
  const [ranTurn, setRanTurn] = useState(false);
  if (chat.streaming && !ranTurn) setRanTurn(true);
  const sdkStatus = liveInTerminal
    ? undefined
    : permId
      ? 'waiting'
      : chat.streaming
        ? 'busy'
        : ranTurn
          ? 'idle'
          : undefined;

  // A file open in the detail is read again each time a call of this chat that
  // wrote it comes back: the count of those calls is the read's key.
  const openFileRel = overlay?.kind === 'file' ? overlay.rel : null;
  const openFileMarks = useMemo(
    () =>
      openFileRel
        ? settledSessionMarks(buildProcessedMessages(chat.displayMessages), project.realPath)
        : null,
    [openFileRel, chat.displayMessages, project.realPath]
  );

  // "Open chat" from a team's detail. The team's lead is this very session:
  // opening it would remount the view and end the live session, so it only
  // closes the detail. Another session ends this one, so a turn in flight asks.
  const openChatFromDetail = useCallback(
    (session: SessionSummary) => {
      if (!onOpenChat) return;
      if (chat.sessionId !== null && session.filename === `${chat.sessionId}.jsonl`) {
        closeOverlay();
        return;
      }
      if (
        chat.streaming &&
        !window.confirm('Opening another session will stop the turn in progress. Continue?')
      ) {
        return;
      }
      closeOverlay();
      onOpenChat(session);
    },
    [onOpenChat, chat.sessionId, chat.streaming, closeOverlay]
  );

  const railToggle = chat.sessionId ? (
    <RailToggle
      collapsed={railCollapsed}
      onToggle={() => setRailCollapsed(collapsed => !collapsed)}
    />
  ) : null;

  // Esc closes the detail — the keyboard half of the crumb and the ✕.
  useEffect(() => {
    if (!overlay) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOverlay(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [overlay]);

  const crumb = overlayCrumb(overlay);
  const showLive =
    chat.streaming &&
    (chat.streamText !== '' || chat.liveTool !== null || chat.liveMessages.length === 0);
  const placeholder = chat.hasConversation
    ? null
    : chat.seedLoading
      ? 'Loading session…'
      : 'Start a new session in this project. Your first message creates the transcript — it streams live here and is saved to disk (readable later in the terminal or as a read-only session), but this view never reloads it from disk.';

  return (
    <VaultLinksProvider root={project.realPath}>
      <div className="cl-chat">
        <TopBar
          // Same stack rule as every frame: with a detail open the arrow returns
          // to the conversation, and only from the conversation does it leave.
          onBack={overlay ? closeOverlay : onBack}
          backLabel={overlay ? 'Back to chat' : 'Sessions'}
          crumbs={[
            {
              label: title,
              accent: !overlay,
              onClick: overlay ? closeOverlay : undefined,
              title: overlay ? 'Back to chat (Esc)' : undefined,
            },
            ...(crumb
              ? [
                  {
                    accent: true,
                    label: (
                      <span className="inline-flex items-center" style={{ gap: 6 }}>
                        {crumb.icon && <span aria-hidden>{crumb.icon}</span>}
                        <span style={{ letterSpacing: '0.1em' }}>
                          {crumb.kind === 'tool'
                            ? crumb.label.toUpperCase()
                            : `${crumb.kind} · ${crumb.label}`}
                        </span>
                      </span>
                    ),
                  },
                ]
              : []),
          ]}
          right={
            overlay ? (
              <>
                {overlay.kind === 'tool' && crumb?.kind === 'tool' && (
                  <span
                    className={`cl-tool-status ${toolRunStatus(overlay.group.result, overlay.group.use.name).tone}`}
                  >
                    {toolRunStatus(overlay.group.result, overlay.group.use.name).label}
                  </span>
                )}
                <CloseOverlayButton label="Back to chat" onClose={closeOverlay} />
                {railToggle}
              </>
            ) : (
              <>
                {liveInTerminal && <LiveInTerminalBadge />}
                {railToggle}
              </>
            )
          }
        />

        <div className="flex min-h-0 flex-1">
          <div
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              position: 'relative',
            }}
          >
            <TranscriptBody
              project={project}
              messages={chat.displayMessages}
              placeholder={placeholder}
              // The session id arrives mid-life and must not re-key the scroller.
              scrollKey={project.hash}
              sessionId={chat.sessionId}
              jumpToMessageRef={jumpToMessageRef}
              summary={summary}
              sdkContextUsage={liveInTerminal ? null : chat.contextUsage}
              sdkSummary={liveInTerminal ? null : chat.summary}
              hidden={overlay !== null}
              onOpenTool={openTool}
              onOpenSkill={openSkill}
              onOpenAgent={openAgent}
              fileOpenerFor={fileOpenerFor}
              // The files the session read, on the column's left edge, as in the Lens.
              contextRail
              // The live turn already prints the running call's note.
              narrate={false}
              tail={
                showLive
                  ? n => (
                      <LiveTurn
                        text={chat.streamText}
                        tool={chat.liveTool}
                        thought={liveThought}
                        turnNumber={n}
                      />
                    )
                  : undefined
              }
              composer={{
                locked: liveInTerminal,
                node: (
                  <ChatComposer
                    projectHash={project.hash}
                    realPath={project.realPath}
                    // Undefined on the first send of a new chat (→ startMessage); set up
                    // front when resuming, and once the SDK reports the id later sends
                    // push into the same live session.
                    sessionId={chat.sessionId ?? undefined}
                    model={inheritedModel}
                    insertPromptRef={insertPromptRef}
                    sending={chat.streaming}
                    errorText={chat.errorText}
                    permRequest={chat.permRequest}
                    permPendingCount={chat.permPendingCount}
                    onRespondPermission={chat.respondPermission}
                    onSend={(text, opts) => void chat.send(text, opts)}
                    onStop={chat.stop}
                    onSideQuestion={sideQuestions.ask}
                    above={<SideQuestionCard thread={sideQuestions} />}
                    onEscape={sideQuestions.exchanges.length > 0 ? sideQuestions.clear : undefined}
                    lockNotice={
                      liveInTerminal
                        ? 'This session is live in your terminal — replying here would race it on the same transcript. The composer unlocks when the terminal session ends.'
                        : null
                    }
                  />
                ),
              }}
            />

            {overlay && (
              <section
                aria-label="Detail"
                className="absolute z-50 flex flex-col overflow-hidden"
                style={{ inset: 0, background: 'var(--cl-paper)' }}
              >
                <SessionDetailPanel
                  overlay={overlay}
                  project={project}
                  sessionId={chat.sessionId}
                  onClose={closeOverlay}
                  fileOpenerFor={fileOpenerFor}
                  fileMarks={openFileMarks}
                  onOpenChat={onOpenChat ? openChatFromDetail : undefined}
                />
              </section>
            )}
          </div>
          {chat.sessionId && !railCollapsed && (
            <MissionRail
              hash={project.hash}
              realPath={project.realPath}
              sessionId={chat.sessionId}
              width={railWidth}
              onWidthChange={setRailWidth}
              onOpenTool={openTool}
              onOpenChange={change => setOverlay({ kind: 'change', change })}
              onOpenAgent={agent => setOverlay({ kind: 'agent', agent })}
              onOpenSkillDef={openSkill}
              onOpenAgentDef={openAgent}
              onOpenTeam={teamName => setOverlay({ kind: 'team', teamName })}
              onLocateMessage={locateRailMessage}
              onUsePrompt={insertRailPrompt}
              usePromptHint="Add to your draft without sending"
              usePromptDisabled={promptUnavailable}
              onOpenFile={openFile}
              onOpenMemory={(path, fallback) => setOverlay({ kind: 'memory', path, fallback })}
              openFile={openFileRel}
              showVitals={false}
              sdkStatus={sdkStatus}
            />
          )}
        </div>
      </div>
    </VaultLinksProvider>
  );
}
