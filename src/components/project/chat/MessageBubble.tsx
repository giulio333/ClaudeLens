import { memo, useState } from 'react';
import type { CSSProperties, Ref } from 'react';
import Markdown from '../../Markdown';
import { ImageFigure } from '../../ImageFigure';
import { imageDataUri } from '../../image-src';
import { AdvisorConsult, ChatContentBlock, Skill, Agent } from '../../../hooks/useIPC';
import type { InboundOrigin, SessionNotice } from '../../../types';
import {
  ProcessedMessage,
  ToolGroup,
  ChatDetailsFilter,
  ClaudeSlashCommand,
  TaskNotification,
  parseAskUserQuestions,
  parseAnswersFromResultText,
  isQuestionDismissed,
  describeTurn,
  confirmedMemoryChanges,
  thinkingNote,
  touchedFiles,
  mergeTouchedFiles,
  TouchedFile,
  skillInitial,
  AGENT_TOOLS,
  PLAN_TOOLS,
  QUESTION_TOOL,
  SKILL_TOOL,
  EXIT_PLAN_TOOL,
  PLAN_OUTCOME_LABEL,
  planOutcome,
  planTitle,
} from './utils';
import { fmtModel, modelColor } from '../utils';
import { agentTintColor } from '../shared/entityOptions';
import { ToolGroupCard } from './ToolGroupCard';
import { artifactOf, isArtifactTool } from './artifact';
import { isMessageTool } from './sent-message';
import { MessageLine } from './MessageLine';
import { CompactionMarker } from './CompactionMarker';
import { previewLine } from './message-line';
import { FileChangesStrip } from './FileChangesStrip';
import { MemoryChangesCard } from './MemoryChangesCard';
import { WebSourcesStrip } from './WebSourcesStrip';
import { WEB_TOOLS } from './web';
import { blockKey, isPersistableMessageUuid } from './highlights';

/** Unobtrusive header button that copies a turn's plain markdown text (text
 *  blocks only — no tools, thinking, or indicators), so pasting into a .md file
 *  reproduces exactly what ClaudeLens renders. Hidden until the turn is hovered. */
function CopyTurnButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    if (!text) return;
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <button
      type="button"
      className="cl-turn-copy"
      onClick={handleCopy}
      aria-label={copied ? 'Copied' : 'Copy message as markdown'}
      title={copied ? 'Copied' : 'Copy message as markdown'}
    >
      {copied ? (
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d="M20 6 9 17l-5-5" />
        </svg>
      ) : (
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <rect x="9" y="9" width="11" height="11" rx="2" />
          <path d="M5 15V5a2 2 0 0 1 2-2h10" />
        </svg>
      )}
    </button>
  );
}

/** Header companion to CopyTurnButton: exports just this turn (seeds the export
 *  selection with the turn's uuid and raises the export sheet). Hidden until hover. */
function ExportTurnButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      className="cl-turn-export"
      onClick={onClick}
      aria-label="Export this message"
      title="Export this message"
    >
      <svg
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
        <path d="M7 10l5 5 5-5" />
        <path d="M12 15V3" />
      </svg>
    </button>
  );
}

/** Compact token count for the notification chips: 55059 → "55.1k". */
/** Lines a paste shows before it folds. */
const PASTE_CLAMP = 12;

/** Text the user pasted into the prompt, set apart from what they typed. A long
 *  paste folds with a fade, like a command's output; the fold is CSS only, so
 *  the whole text stays in the DOM for find and the highlight offsets. */
function PastedText({ text, hlBlock }: { text: string; hlBlock?: string }) {
  const [expanded, setExpanded] = useState(false);
  const lines = text.split('\n').length;
  const foldable = lines > PASTE_CLAMP;
  return (
    <div
      className={`cl-pasted${foldable && !expanded ? ' is-clamped' : ''}`}
      style={{ '--paste-clamp': PASTE_CLAMP } as CSSProperties}
    >
      <span className="cl-pasted-label">Pasted</span>
      <p className="cl-message-text cl-pasted-text" data-hl-block={hlBlock}>
        {text}
      </p>
      {foldable && (
        <button type="button" className="cl-pasted-toggle" onClick={() => setExpanded(e => !e)}>
          {expanded ? 'Collapse' : `Show all ${lines} lines`}
        </button>
      )}
    </div>
  );
}

function fmtTokens(n: number): string {
  if (n < 1000) return String(n);
  return `${(n / 1000).toFixed(n < 10000 ? 1 : 0)}k`;
}

/** Duration in ms → "1m23s" / "8.3s" for the notification chips. */
function fmtDuration(ms: number): string {
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)}s`;
  const m = Math.floor(s / 60);
  return `${m}m${Math.round(s - m * 60)}s`;
}

/** Compact, non-interactive marker for a harness task-notification (background
 *  agent/task completed). The agent's output is surfaced in Mission Control, so
 *  the card is a quiet event marker — no expand, no click. Subagent metrics
 *  (tokens / tool calls / duration), when present, render as inline chips. */
function TaskNotificationCard({
  notification,
  timestamp,
}: {
  notification: TaskNotification;
  timestamp?: string;
}) {
  const { summary, usage } = notification;
  const chips: string[] = [];
  if (usage?.tokens != null) chips.push(`${fmtTokens(usage.tokens)} tok`);
  if (usage?.toolUses != null)
    chips.push(`${usage.toolUses} ${usage.toolUses === 1 ? 'tool' : 'tools'}`);
  if (usage?.durationMs != null) chips.push(fmtDuration(usage.durationMs));

  return (
    <div className="cl-notif-card">
      <div className="cl-notif-card-main">
        <span className="cl-notif-summary">{summary}</span>
        <span className="cl-notif-right">
          {chips.length > 0 && <span className="cl-notif-usage">{chips.join(' · ')}</span>}
          {timestamp && <time>{timestamp}</time>}
        </span>
      </div>
    </div>
  );
}

/** AskUserQuestion card: surfaces the prompts and chosen answers, always visible. */
function AskQuestionCard({ group }: { group: ToolGroup }) {
  const questions = parseAskUserQuestions(group.use.input as Record<string, unknown>);
  if (questions.length === 0) return null;
  const resultText = group.result?.content ?? '';
  const answers = group.result ? parseAnswersFromResultText(resultText) : {};
  const pending = !group.result;
  // L'utente ha chiuso la domanda senza rispondere (clarify / continua a parlare):
  // il result esiste ma è una rejection, non ci sono risposte da evidenziare.
  const dismissed =
    !pending && Object.keys(answers).length === 0 && isQuestionDismissed(resultText);

  return (
    <div className="cl-ask-card">
      <div className="cl-ask-card-kicker">
        <span className="cl-ask-card-ic">?</span>
        <span className="lbl">Question asked</span>
        <span
          className="cl-ask-card-status"
          data-pending={pending || undefined}
          data-dismissed={dismissed || undefined}
        >
          {pending ? 'Waiting for reply' : dismissed ? 'No answer · kept talking' : 'Answered'}
        </span>
      </div>
      {questions.map((q, i) => {
        const chosen = answers[q.question];
        return (
          <div key={i} className="cl-ask-card-q" data-dismissed={dismissed || undefined}>
            <div className="cl-ask-card-question">{q.question}</div>
            <div className="cl-ask-card-options">
              {q.options.map((opt, j) => {
                const selected = chosen ? opt.label === chosen : false;
                return (
                  <div key={j} className="cl-ask-card-option" data-selected={selected || undefined}>
                    <span className="cl-ask-card-option-label">{opt.label}</span>
                    {opt.description && (
                      <span className="cl-ask-card-option-desc">{opt.description}</span>
                    )}
                  </div>
                );
              })}
            </div>
            {dismissed && (
              <div className="cl-ask-card-custom cl-ask-card-custom--dismissed">
                No answer provided — the user replied without picking an option.
              </div>
            )}
            {chosen && !q.options.some(o => o.label === chosen) && (
              <div className="cl-ask-card-custom">
                Reply: <b>{chosen}</b>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function ThinkingBlock({ thinking }: { thinking: string }) {
  const [open, setOpen] = useState(false);
  if (!thinking) return null;
  return (
    <div className="cl-thinking">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="cl-thinking-toggle"
        aria-label={`Thinking — ${open ? 'collapse' : 'expand'} content`}
        aria-expanded={open}
      >
        <span className="tw">Thinking</span>
        <svg
          className="caret"
          width="9"
          height="9"
          viewBox="0 0 9 9"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        >
          <path d="M3 1.5L6 4.5L3 7.5" />
        </svg>
        <b>{open ? 'Hide' : 'Show'}</b>
      </button>
      {open && <pre className="cl-thinking-body">{thinking}</pre>}
    </div>
  );
}

/** A short `thinking` block, drawn where the terminal draws it — inline, never
 *  folded — but labelled and quieter than the answer, since it is Claude's note
 *  on its way there. `findKey` puts it under the find layer's paint; it is not a
 *  `data-hl-block`, whose index belongs to the turn's text blocks. */
function ThinkingNote({ text, findKey }: { text: string; findKey: string }) {
  return (
    <div className="cl-thinking-note">
      <span className="cl-thinking-note-tag">Thinking</span>
      <div className="cl-thinking-note-body" data-find-block={findKey}>
        <Markdown>{text}</Markdown>
      </div>
    </div>
  );
}

/** Plan-mode milestone rendered as an editorial card. EnterPlanMode is a bare
 *  marker; ExitPlanMode is the plan's title and what became of it — the plan
 *  itself is one click away, drawn as the document it is (`FileSheet`). */
function PlanCard({ group, onOpen }: { group: ToolGroup; onOpen: () => void }) {
  const input = group.use.input as Record<string, unknown>;
  const isExit = group.use.name === EXIT_PLAN_TOOL;
  const title = planTitle(typeof input.plan === 'string' ? input.plan : '') ?? 'Untitled plan';
  const outcome = planOutcome(group.result);

  return (
    <button
      type="button"
      className="cl-plan-card"
      onClick={onOpen}
      title={isExit ? 'Open the plan' : 'View plan detail'}
    >
      <span className="top">
        <span className="ic">P</span>
        <span className="lbl">{isExit ? 'Plan' : 'Plan mode'}</span>
        {isExit && (
          <span className="chip" data-outcome={outcome}>
            {PLAN_OUTCOME_LABEL[outcome]}
          </span>
        )}
      </span>
      {isExit ? (
        <span className="title">{title}</span>
      ) : (
        <span className="desc">Claude entered plan mode to design an approach before editing.</span>
      )}
    </button>
  );
}

function SlashCommandCard({
  command,
  timestamp,
}: {
  command: ClaudeSlashCommand;
  timestamp?: string;
}) {
  const [open, setOpen] = useState(false);
  // Nascondi args se è solo l'echo del command name (es. <command-message>model</command-message> per /model)
  const showArgs = command.args && command.args !== command.command;
  const hasExpandable = !!(showArgs || command.output);
  const status = hasExpandable ? (open ? '▾' : '→') : '';

  return (
    <div
      className={`cl-command-card${open ? ' is-open' : ''}`}
      style={{ '--tint': 'var(--cl-accent)' } as CSSProperties}
    >
      <div className="cl-command-card-row">
        <button
          type="button"
          onClick={() => hasExpandable && setOpen(o => !o)}
          className={`cl-command-card-main${!hasExpandable ? ' is-static' : ''}`}
          aria-expanded={hasExpandable ? open : undefined}
        >
          <span className="cl-command-mono">/</span>
          <span className="cl-command-id">
            <span className="cl-command-name">/{command.command}</span>
            {command.description && (
              <span className="cl-command-preview">{command.description}</span>
            )}
          </span>
          <span className="cl-command-right">
            {timestamp && <time className="cl-command-time">{timestamp}</time>}
            {status && <span className="cl-command-status">{status}</span>}
          </span>
        </button>
      </div>
      {open && (
        <div className="cl-command-expanded">
          {showArgs && (
            <div className="cl-command-section">
              <div className="cl-command-section-title">Args</div>
              <pre>{command.args}</pre>
            </div>
          )}
          {command.output && (
            <div className="cl-command-section">
              <div className="cl-command-section-title">Output</div>
              <pre>{command.output}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Inline card for a Skill invocation — a first-class sibling of SlashCommandCard
 *  with a first-letter orb (no icon), the skill description, and an expandable
 *  body surfacing the skill's definition (scope / model / tools / arguments) plus
 *  a "View skill →" deep link. The link only shows once the card is expanded. */
function SkillCommandCard({
  command,
  timestamp,
  skill,
  onOpenSkill,
}: {
  command: ClaudeSlashCommand;
  timestamp?: string;
  skill?: Skill;
  onOpenSkill?: (skill: Skill) => void;
}) {
  const [open, setOpen] = useState(false);
  const desc =
    skill?.description ??
    (command.description !== 'Claude Code command' ? command.description : '');
  const showArgs = command.args && command.args !== command.command;
  const metaRows: [string, string][] = [];
  if (skill?.scope) metaRows.push(['Scope', skill.scope]);
  if (skill?.model) metaRows.push(['Model', skill.model]);
  if (skill?.argumentHint) metaRows.push(['Arguments', skill.argumentHint]);
  if (skill?.allowedTools?.length) metaRows.push(['Tools', skill.allowedTools.join(', ')]);
  const canOpen = !!(skill && onOpenSkill);
  const hasExpandable = metaRows.length > 0 || !!showArgs || !!command.output || canOpen;
  const status = hasExpandable ? (open ? '▾' : '→') : '';

  return (
    <div
      className={`cl-command-card cl-skill-card${open ? ' is-open' : ''}`}
      style={{ '--tint': 'var(--cl-accent)' } as CSSProperties}
    >
      <div className="cl-command-card-row">
        <button
          type="button"
          onClick={() => hasExpandable && setOpen(o => !o)}
          className={`cl-command-card-main${!hasExpandable ? ' is-static' : ''}`}
          aria-expanded={hasExpandable ? open : undefined}
        >
          <span className="cl-command-mono" aria-hidden>
            {skillInitial(command.command)}
          </span>
          <span className="cl-command-id">
            <span className="cl-command-name">
              <span className="cl-skill-tag">Skill</span>/{command.command}
            </span>
            {desc && <span className="cl-command-preview">{desc}</span>}
          </span>
          <span className="cl-command-right">
            {timestamp && <time className="cl-command-time">{timestamp}</time>}
            {status && <span className="cl-command-status">{status}</span>}
          </span>
        </button>
      </div>
      {open && (
        <div className="cl-command-expanded">
          {metaRows.length > 0 && (
            <div className="cl-command-section cl-skill-meta">
              {metaRows.map(([label, value]) => (
                <div key={label} className="cl-skill-meta-row">
                  <span className="k">{label}</span>
                  <span className="v">{value}</span>
                </div>
              ))}
            </div>
          )}
          {showArgs && (
            <div className="cl-command-section">
              <div className="cl-command-section-title">Args</div>
              <pre>{command.args}</pre>
            </div>
          )}
          {command.output && (
            <div className="cl-command-section">
              <div className="cl-command-section-title">Output</div>
              <pre>{command.output}</pre>
            </div>
          )}
          {canOpen && (
            <div className="cl-command-section cl-entity-link-row">
              <button type="button" className="cl-entity-link" onClick={() => onOpenSkill!(skill!)}>
                View skill →
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Collapsed marker for a run of consecutive tool-only turns in minimal mode.
 *  A single badge with a "× N" multiplier replaces the stack of identical
 *  "1 tool hidden" rows so a long sequence of tool calls reads as one marker. */
export function ToolsHiddenBadge({
  count,
  files = [],
  web = [],
  onOpenTool,
}: {
  count: number;
  files?: TouchedFile[];
  /** The run's web calls: their sources stay on screen when the calls don't. */
  web?: ToolGroup[];
  onOpenTool?: (group: ToolGroup) => void;
}) {
  if (count <= 0) return null;
  return (
    <div className="cl-turn-tools-hidden">
      <span className="cl-turn-tools-hidden-badge">
        {count === 1 ? '1 tool hidden' : 'tools hidden'}
        {count > 1 && <span className="cl-turn-tools-hidden-x">×{count}</span>}
      </span>
      <WebSourcesStrip groups={web} onOpen={onOpenTool} />
      <FileChangesStrip files={files} />
    </div>
  );
}

/** Marker for an `advisor` consult: Claude asked a stronger reviewer model to
 *  look at the conversation before carrying on. The reviewer answers Claude,
 *  not the user, and Claude Code stores that answer encrypted
 *  (`advisor_redacted_result`) — so there is nothing to expand. The marker
 *  states that it happened, what it took and what it cost, and nothing more. */
export function AdvisorBadge({ consult }: { consult: AdvisorConsult }) {
  return (
    <div className="cl-advisor-mark">
      <AdvisorChip consult={consult} />
    </div>
  );
}

/** The pill itself — also worn in a turn header when the consult happens to
 *  share its message with renderable content (the live stream delivers a whole
 *  assistant message at once, where a stored transcript splits it into rows). */
export function AdvisorChip({ consult }: { consult: AdvisorConsult }) {
  const tokens =
    consult.inputTokens != null && consult.outputTokens != null
      ? consult.inputTokens + consult.outputTokens
      : null;
  const detail: string[] = [];
  if (consult.model) detail.push(fmtModel(consult.model));
  if (consult.durationSeconds != null) detail.push(fmtDuration(consult.durationSeconds * 1000));
  if (tokens != null) detail.push(`${fmtTokens(tokens)} tok`);
  return (
    <span
      className="cl-advisor-badge"
      title={
        tokens != null
          ? `Claude consulted the advisor model — ${consult.inputTokens?.toLocaleString()} in / ${consult.outputTokens?.toLocaleString()} out tokens. The advice is stored encrypted and cannot be shown.`
          : 'Claude consulted the advisor model. The advice is stored encrypted and cannot be shown.'
      }
    >
      advisor
      {detail.length > 0 && <span className="cl-advisor-detail">{detail.join(' · ')}</span>}
    </span>
  );
}

// Memoized: with a stable `processed` (from ChatView's useMemo) and a stable
// `onOpenToolDetail` setter, bubbles don't re-render on header-collapse / export
// state changes — only when their own props actually change.
/** A message this session did not type: sent by another Claude Code session on
 *  the machine, or by an agent running inside this one.
 *
 *  It keeps the geometry of a user turn — it IS an input to the turn that
 *  follows, and reading it as anything else loses the plot — but it is drawn as
 *  one line (`MessageLine`, shared with the half this session sends): who wrote,
 *  the first line of what they wrote, when it landed. The message opens on ask.
 *  What is drawn is `origin.body`, the message alone: the row's own text wraps
 *  it in a `<cross-session-message>` tag and some 700 characters of safety
 *  preamble addressed to Claude, and neither is something a reader should see.
 *
 *  The exchange it belongs to is not offered here — Mission Control's MESSAGES
 *  dock is the way in (#280) — so the row carries no control at all.
 *
 *  The name is the sender's own claim and it moves — a background session
 *  renames itself once it has a topic — so it labels the row and nothing hangs
 *  off it; the pid, which the receiver verified off the socket, is what the
 *  title attribute reports. */
export function InboundMessage({
  origin,
  text,
  timestamp,
}: {
  origin: InboundOrigin;
  text: string;
  timestamp: string;
}) {
  const what = origin.from === 'agent' ? 'agent in this session' : 'another session';
  const identity =
    origin.from === 'agent'
      ? origin.handback
        ? 'The final report of an agent this session ran in the background.'
        : 'An agent running inside this session sent this message.'
      : origin.pid != null
        ? `Another Claude Code session sent this message. Verified sender pid ${origin.pid}; the name is the sender's own and can change.`
        : "Another Claude Code session sent this message. The name is the sender's own and can change.";

  return (
    <div className="cl-inbound">
      <MessageLine
        direction="in"
        who={origin.name ?? (origin.taskId ? `agent ${origin.taskId}` : what)}
        what={what}
        agent={origin.from === 'agent'}
        title={identity}
        preview={previewLine(text)}
        body={text}
        time={timestamp}
        queued={origin.queued}
      />
    </div>
  );
}

/** A line the harness put in the transcript that nobody said: a session going
 *  idle, an agent finishing, a turn resumed after a usage limit. It explains
 *  why the next turn happened, so it is not hidden — but it is not a message,
 *  so it is a marker, the way an `advisor` consult is. */
function NoticeMarker({ notice, timestamp }: { notice: SessionNotice; timestamp: string }) {
  const label =
    notice.kind === 'session-idle'
      ? 'session idle'
      : notice.kind === 'agent-idle'
        ? 'agent done'
        : notice.kind === 'branch-change'
          ? 'branch'
          : 'resumed';
  return (
    <div className="cl-notice-mark">
      <span className="cl-notice-badge" title={notice.text}>
        {label}
        {notice.subject && <span className="cl-notice-subject">{notice.subject}</span>}
      </span>
      <span className="cl-notice-text">{notice.text}</span>
      {timestamp && <time className="cl-notice-time">{timestamp}</time>}
    </div>
  );
}

export const MessageBubble = memo(function MessageBubble({
  processed,
  detailsFilter,
  onOpenToolDetail,
  agentColorOf,
  skillOf,
  onOpenSkill,
  agentOf,
  onOpenAgent,
  turnIndex,
  isContinuation,
  innerRef,
  hiddenToolCount = 0,
  hiddenFiles = [],
  hiddenWeb = [],
  selectionMode = false,
  selected = false,
  onToggleSelect,
  onExportTurn,
}: {
  processed: ProcessedMessage;
  detailsFilter: ChatDetailsFilter;
  onOpenToolDetail: (group: ToolGroup) => void;
  /** Resolves a dispatched sub-agent's identity color from its `subagent_type`. */
  agentColorOf?: (subagentType: string) => string | undefined;
  /** Resolves a skill definition from a slash-command name (for the skill card link). */
  skillOf?: (name: string) => Skill | undefined;
  /** Navigates to the skill detail view (deep link from an expanded skill card). */
  onOpenSkill?: (skill: Skill) => void;
  /** Resolves an agent definition from its `subagent_type` (for the agent card link). */
  agentOf?: (subagentType: string) => Agent | undefined;
  /** Navigates to the agent detail view (deep link from an expanded agent card). */
  onOpenAgent?: (agent: Agent) => void;
  turnIndex?: number;
  /** True when this turn follows a turn from the same role — hides the orb to group consecutive messages. */
  isContinuation?: boolean;
  /** Forwarded ref to the turn <article> so the minimap can scroll-spy / jump to it. */
  innerRef?: Ref<HTMLElement>;
  /** Count of tool-only turns collapsed *out of this same assistant turn* (their
   *  tool_use lines were persisted separately) — surfaced as a header chip. */
  hiddenToolCount?: number;
  /** Files touched by that collapsed run of hidden tools, shown at the turn foot. */
  hiddenFiles?: TouchedFile[];
  /** Web calls of that collapsed run — their sources are shown at the turn foot. */
  hiddenWeb?: ToolGroup[];
  /** Selective export: show a per-turn checkbox so the turn can be picked. */
  selectionMode?: boolean;
  /** Whether this turn is currently picked for selective export. */
  selected?: boolean;
  /** Toggle this turn's selection (by message uuid). */
  onToggleSelect?: (uuid: string) => void;
  /** Export just this turn — seeds the selection and raises the export sheet. */
  onExportTurn?: (uuid: string) => void;
}) {
  const { msg, toolGroups, command, notification } = processed;
  const isUser = msg.role === 'user';
  // Only durable transcript messages anchor highlights — never the optimistic
  // mid-stream bubble, whose synthetic uuid is replaced on reconcile (which would
  // orphan any highlight stored against it). Gate the data-hl-block attribute.
  const canHighlight = isPersistableMessageUuid(msg.uuid);

  const textBlocks = msg.content.filter(b => b.type === 'text') as Extract<
    ChatContentBlock,
    { type: 'text' }
  >[];
  const thinkingBlocks = msg.content.filter(b => b.type === 'thinking') as Extract<
    ChatContentBlock,
    { type: 'thinking' }
  >[];
  // Screenshots pasted into the prompt, mostly: a user row with a `[Image #1]`
  // placeholder in its text and the picture beside it.
  const imageBlocks = msg.content.filter(b => b.type === 'image') as Extract<
    ChatContentBlock,
    { type: 'image' }
  >[];
  const agentGroups = toolGroups.filter(g => AGENT_TOOLS.has(g.use.name));
  const planGroups = toolGroups.filter(g => PLAN_TOOLS.has(g.use.name));
  const skillGroups = toolGroups.filter(g => g.use.name === SKILL_TOOL);
  // Only the calls that really published a page: a quickstart or a listing is
  // plumbing, and MIN is the density that hides plumbing.
  const artifactGroups = toolGroups.filter(g => isArtifactTool(g.use.name) && artifactOf(g));
  const questionGroups = toolGroups.filter(g => g.use.name === QUESTION_TOOL);
  // Messages this session sent to another, or to an agent inside it.
  const messageGroups = toolGroups.filter(g => isMessageTool(g.use.name));
  const webGroups = toolGroups.filter(g => WEB_TOOLS.has(g.use.name));
  const memoryChanges = confirmedMemoryChanges(toolGroups);
  // Tools rendered by the generic stack: never include AskUserQuestion (we have
  // a dedicated card) and, in minimal, never include agent dispatches either
  // (those use the AgentDispatchCard).
  const standardToolGroups = toolGroups.filter(g => g.use.name !== QUESTION_TOOL);

  const showThinking = detailsFilter === 'all';
  const showTools = detailsFilter === 'all';
  const showToolDetails = detailsFilter === 'all';
  // In minimal mode tools are hidden, but agent dispatches stay visible so the
  // reader can see when Claude Code delegated work to a sub-agent.
  const showAgentStrip = detailsFilter === 'minimal' && agentGroups.length > 0;
  // Plan-mode milestones surface as a dedicated strip in minimal (raw card in full).
  const showPlanStrip = detailsFilter === 'minimal' && planGroups.length > 0;
  // Agentic skills get a dedicated minimal strip too (raw tool card in full),
  // so a skill reads as a first-class unit instead of a hidden tool.
  const showSkillStrip = detailsFilter === 'minimal' && skillGroups.length > 0;
  // A published page is an outcome of the turn, like a delegated agent or a
  // skill run — and the one outcome that outlives the session, so MIN keeps it
  // as a single line: the page's name and its link, nothing else.
  const showArtifactStrip = detailsFilter === 'minimal' && artifactGroups.length > 0;
  // A message sent to another session is conversation, not plumbing: MIN keeps
  // it as one line — who it went to, its summary, whether it left — the way it
  // keeps the inbound half as a turn of its own.
  const showMessageStrip = detailsFilter === 'minimal' && messageGroups.length > 0;
  // Questions are first-class content: always visible regardless of filter.
  const showQuestions = questionGroups.length > 0;

  const hasVisibleContent =
    msg.aborted === true ||
    textBlocks.length > 0 ||
    // A prompt that is only a pasted image has no text and no tools, and
    // used to be dropped here — the turn reacting to it read as reacting to
    // nothing.
    imageBlocks.length > 0 ||
    thinkingBlocks.some(b => thinkingNote(b.thinking)) ||
    (showThinking && thinkingBlocks.some(b => b.thinking && !thinkingNote(b.thinking))) ||
    (showTools && standardToolGroups.length > 0) ||
    showAgentStrip ||
    showPlanStrip ||
    showSkillStrip ||
    showArtifactStrip ||
    showMessageStrip ||
    memoryChanges.length > 0 ||
    showQuestions ||
    // An advisor consult sharing a message with hidden content: the header chip
    // is then the only thing left to render, and dropping the turn would lose it.
    !!processed.advisor;

  // Tool-only turns (no text/agents/questions) render nothing here: in minimal
  // mode ChatView collapses runs of them into a single <ToolsHiddenBadge>, and
  // in full mode they always have visible content. So a bare turn is dropped.
  if (!hasVisibleContent) return null;

  // Role identity is resolved by the shared describeTurn() so the minimap and
  // the rendered bubble always agree on who's speaking.
  const isCommandTurn = !!command;
  // The rail orb of an agent turn wears the dispatched sub-agent's identity color
  // (same resolution the dispatch card uses); resolved inside describeTurn so the
  // minimap dots and the bubble orb always agree.
  const {
    variant: roleVariant,
    label: roleLabel,
    initial: roleInitial,
    color: roleColor,
  } = describeTurn(processed, detailsFilter, t => agentTintColor(agentColorOf?.(t)));

  // Deep link surfaced at the foot of an expanded agent-dispatch card — resolves
  // the dispatched sub-agent's definition by type, mirroring the skill card link.
  const agentLink = (group: ToolGroup): { label: string; onClick: () => void } | undefined => {
    if (!AGENT_TOOLS.has(group.use.name) || !agentOf || !onOpenAgent) return undefined;
    const t = (group.use.input as Record<string, unknown>).subagent_type as string | undefined;
    const agent = t ? agentOf(t) : undefined;
    return agent ? { label: 'View agent', onClick: () => onOpenAgent(agent) } : undefined;
  };

  // Guard against a missing/invalid timestamp (e.g. a synthetic slash-command
  // message): format only when the date is real, else render nothing — never the
  // literal "Invalid Date".
  const parsedTs = new Date(msg.timestamp);
  const timestamp = Number.isNaN(parsedTs.getTime())
    ? ''
    : parsedTs.toLocaleTimeString('it-IT', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      });
  const turnNumber = turnIndex !== undefined ? String(turnIndex).padStart(2, '0') : roleInitial;

  // Notification turn: compact system-event card. The orb carries the status
  // color (green/red/gray) — no duplicate dot inside the card.
  if (notification) {
    const parsedTs = new Date(msg.timestamp);
    const ts = Number.isNaN(parsedTs.getTime())
      ? ''
      : parsedTs.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false });
    const st = notification.status;
    const orbColor =
      st === 'completed'
        ? 'var(--cl-ok)'
        : st === 'failed' || st === 'error'
          ? 'var(--cl-danger)'
          : 'var(--cl-ink-3)';
    return (
      <article
        className={`cl-turn cl-turn--notification${isContinuation ? ' cl-turn--continuation' : ''}`}
        style={{ '--turn-role-color': orbColor, '--notif-orb': orbColor } as CSSProperties}
        ref={innerRef}
        data-n={turnIndex}
      >
        <aside className="cl-turn-rail">
          <span className="cl-turn-orb cl-turn-orb--notif" aria-label="Task event" />
          <span className="cl-turn-index">
            {turnIndex !== undefined ? String(turnIndex).padStart(2, '0') : 'T'}
          </span>
          <span className="cl-turn-spine" aria-hidden />
        </aside>
        <section className="cl-turn-body">
          <TaskNotificationCard notification={notification} timestamp={ts} />
        </section>
      </article>
    );
  }

  // A harness notice: one line on the rail, never a turn. Same treatment as the
  // advisor marker — it happened, it explains the next turn, nobody said it.
  if (msg.notice) {
    return (
      <article
        className={`cl-turn cl-turn--notice${isContinuation ? ' cl-turn--continuation' : ''}`}
        ref={innerRef}
        data-n={turnIndex}
      >
        <aside className="cl-turn-rail">
          <span className="cl-turn-orb cl-turn-orb--notif" aria-label="Session event" />
          <span className="cl-turn-spine" aria-hidden />
        </aside>
        <section className="cl-turn-body">
          {msg.notice.kind === 'compaction' ? (
            <CompactionMarker notice={msg.notice} timestamp={timestamp} />
          ) : (
            <NoticeMarker notice={msg.notice} timestamp={timestamp} />
          )}
        </section>
      </article>
    );
  }

  // A message from another session, or from an agent inside this one: a turn of
  // its own, with the sender on it. It is an input to what follows, like a user
  // turn — but it was not this user, and the strip is what says so.
  if (msg.inbound) {
    const body = textBlocks.map(b => b.text).join('\n\n');
    return (
      <article
        className={`cl-turn cl-turn--inbound${isContinuation ? ' cl-turn--continuation' : ''}`}
        ref={innerRef}
        data-n={turnIndex}
      >
        <aside className="cl-turn-rail">
          <span className="cl-turn-orb cl-turn-orb--inbound" aria-label="Incoming message">
            ⇢
          </span>
          <span className="cl-turn-index">{turnNumber}</span>
          <span className="cl-turn-spine" aria-hidden />
        </aside>
        <section className="cl-turn-body">
          <InboundMessage origin={msg.inbound} text={body} timestamp={timestamp} />
        </section>
      </article>
    );
  }

  // Command turn: layout snello, niente "YOU · time", solo la card del comando.
  // Una skill (slash command con `isSkill` o che risolve a una skill nota) usa
  // la SkillCommandCard di prima classe; un comando normale la SlashCommandCard.
  if (isCommandTurn && command) {
    const skill = skillOf?.(command.command);
    const isSkill = command.isSkill || !!skill;
    return (
      <article
        className={`cl-turn cl-turn--${roleVariant}${isContinuation ? ' cl-turn--continuation' : ''}`}
        style={{ '--turn-role-color': roleColor } as CSSProperties}
        ref={innerRef}
        data-n={turnIndex}
      >
        <aside className="cl-turn-rail">
          <span className="cl-turn-orb" aria-label={roleLabel}>
            {roleInitial}
          </span>
          <span className="cl-turn-index">{turnNumber}</span>
          <span className="cl-turn-spine" aria-hidden />
        </aside>
        <section className="cl-turn-body">
          {isSkill ? (
            <SkillCommandCard
              command={command}
              timestamp={timestamp}
              skill={skill}
              onOpenSkill={onOpenSkill}
            />
          ) : (
            <SlashCommandCard command={command} timestamp={timestamp} />
          )}
        </section>
      </article>
    );
  }

  const isAgentOnly = showAgentStrip && textBlocks.length === 0 && !msg.aborted;

  return (
    <article
      className={`cl-turn cl-turn--${roleVariant}${isContinuation ? ' cl-turn--continuation' : ''}${showTools && textBlocks.length === 0 && thinkingBlocks.length === 0 ? ' cl-turn--tool-only' : ''}${isAgentOnly ? ' cl-turn--agent-only' : ''}`}
      style={{ '--turn-role-color': roleColor } as CSSProperties}
      ref={innerRef}
      data-n={turnIndex}
    >
      <aside className="cl-turn-rail">
        <span className="cl-turn-orb">{roleInitial}</span>
        <span className="cl-turn-index">{turnNumber}</span>
        <span className="cl-turn-spine" aria-hidden />
      </aside>

      <section className="cl-turn-body">
        <header className="cl-turn-head">
          {selectionMode && (
            <button
              type="button"
              className="cl-turn-select"
              role="checkbox"
              aria-checked={selected}
              data-on={selected || undefined}
              aria-label={selected ? 'Deselect message' : 'Select message'}
              onClick={() => onToggleSelect?.(msg.uuid)}
            >
              {selected && (
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  <path d="M20 6 9 17l-5-5" />
                </svg>
              )}
            </button>
          )}
          <span className="cl-turn-who">{roleLabel}</span>
          {processed.advisor && <AdvisorChip consult={processed.advisor} />}
          {msg.aborted && <span className="cl-turn-interrupted-badge">Response interrupted</span>}
          {msg.queued && (
            // Typed while Claude was already working, and absorbed into that
            // turn — so it was never a turn of its own, and the reply to it sits
            // inside the turn above rather than below (#245).
            <span
              className="cl-turn-queued-badge"
              title="Typed while Claude was working on the previous turn"
            >
              sent mid-turn
            </span>
          )}
          {timestamp &&
            !(showTools && textBlocks.length === 0 && thinkingBlocks.length === 0) &&
            !(showAgentStrip && textBlocks.length === 0) && (
              <>
                <span className="cl-turn-sep">·</span>
                <time>{timestamp}</time>
              </>
            )}
          {msg.model && msg.role === 'assistant' && (
            <>
              <span className="cl-turn-sep cl-turn-sep--model">·</span>
              {msg.model === '<synthetic>' ? (
                // Output of a built-in slash command (/context, /usage, …) — not a
                // real model turn, so label it as such instead of showing the raw
                // "<synthetic>" model tag.
                <span className="cl-turn-model-chip cl-turn-model-chip--synthetic">
                  Command output
                </span>
              ) : (
                <span
                  className="cl-turn-model-chip"
                  style={{ '--mt': modelColor(msg.model) } as CSSProperties}
                >
                  {fmtModel(msg.model)}
                </span>
              )}
            </>
          )}
          {hiddenToolCount > 0 && (
            <span className="cl-turn-tools-hidden-badge">
              {hiddenToolCount === 1 ? '1 tool hidden' : 'tools hidden'}
              {hiddenToolCount > 1 && (
                <span className="cl-turn-tools-hidden-x">×{hiddenToolCount}</span>
              )}
            </span>
          )}
          {(() => {
            // Tools collapsed into the "N tools" badge — minus anything already
            // surfaced as its own strip (agent dispatches, agentic skills).
            const stripHidden = standardToolGroups.filter(
              g =>
                !(showAgentStrip && AGENT_TOOLS.has(g.use.name)) &&
                !(showSkillStrip && g.use.name === SKILL_TOOL) &&
                !(showMessageStrip && isMessageTool(g.use.name)) &&
                (g.use.name === 'Bash' || !memoryChanges.some(touch => touch.items.includes(g)))
            ).length;
            return stripHidden > 0 && !showTools ? (
              <span className="cl-turn-tool-count">
                {stripHidden} tool{stripHidden === 1 ? '' : 's'}
              </span>
            ) : null;
          })()}
          {textBlocks.length > 0 && (
            <>
              <CopyTurnButton text={textBlocks.map(b => b.text).join('\n\n')} />
              {onExportTurn && <ExportTurnButton onClick={() => onExportTurn(msg.uuid)} />}
            </>
          )}
        </header>

        {thinkingBlocks.map((b, i) => {
          const note = thinkingNote(b.thinking);
          if (note) return <ThinkingNote key={i} text={note} findKey={`${msg.uuid}:think-${i}`} />;
          return showThinking ? <ThinkingBlock key={i} thinking={b.thinking} /> : null;
        })}

        <div className="cl-turn-content">
          {textBlocks.map((b, i) =>
            isUser && b.pasted ? (
              <PastedText
                key={i}
                text={b.text}
                hlBlock={canHighlight ? blockKey(msg.uuid, i) : undefined}
              />
            ) : isUser ? (
              <p
                key={i}
                className="cl-message-text cl-message-text--user"
                data-hl-block={canHighlight ? blockKey(msg.uuid, i) : undefined}
              >
                {b.text}
              </p>
            ) : (
              <div
                key={i}
                className="cl-message-text cl-message-text--assistant"
                data-hl-block={canHighlight ? blockKey(msg.uuid, i) : undefined}
              >
                <Markdown>{b.text}</Markdown>
              </div>
            )
          )}
          {imageBlocks.length > 0 && (
            <div className="cl-image-row">
              {imageBlocks.map((b, i) => (
                <ImageFigure key={i} src={imageDataUri(b)} alt={`Image ${i + 1}`} />
              ))}
            </div>
          )}
        </div>

        {memoryChanges.length > 0 && (
          <MemoryChangesCard changes={memoryChanges} onOpenTool={onOpenToolDetail} />
        )}

        {!showTools && (hiddenWeb.length > 0 || webGroups.length > 0) && (
          // Pages fetched and searches run — the folded run's and this turn's
          // own. MIN hides the calls; the sources are what the answer stands on.
          <WebSourcesStrip groups={[...hiddenWeb, ...webGroups]} onOpen={onOpenToolDetail} />
        )}

        {!showTools &&
          (() => {
            // Files touched in this turn — the run of tool-only turns folded back
            // into it (their tool_use lines were persisted separately) plus this
            // turn's own (hidden) file tools. One chip per file at the turn foot.
            const ownFiles = touchedFiles(
              standardToolGroups.filter(g => !AGENT_TOOLS.has(g.use.name))
            ).filter(
              file =>
                file.action === 'deleted' || !memoryChanges.some(touch => touch.path === file.path)
            );
            const allFiles = mergeTouchedFiles(hiddenFiles, ownFiles);
            return allFiles.length > 0 ? <FileChangesStrip files={allFiles} /> : null;
          })()}

        {showQuestions && (
          <div className="cl-ask-stack">
            {questionGroups.map(group => (
              <AskQuestionCard key={group.use.id} group={group} />
            ))}
          </div>
        )}

        {showAgentStrip && (
          <div className="cl-tool-stack cl-tool-stack--chips">
            {agentGroups.map(group => {
              const link = agentLink(group);
              return (
                <ToolGroupCard
                  key={group.use.id}
                  group={group}
                  showDetails
                  collapsible
                  tint={agentTintColor(
                    agentColorOf?.(
                      (group.use.input as Record<string, unknown>).subagent_type as string
                    )
                  )}
                  detailLabel={link?.label}
                  onViewDetail={link?.onClick}
                />
              );
            })}
          </div>
        )}

        {showPlanStrip && (
          <div className="cl-plan-stack">
            {planGroups.map(group => (
              <PlanCard key={group.use.id} group={group} onOpen={() => onOpenToolDetail(group)} />
            ))}
          </div>
        )}

        {showSkillStrip && (
          <div className="cl-tool-stack cl-tool-stack--chips">
            {skillGroups.map(group => (
              <ToolGroupCard
                key={group.use.id}
                group={group}
                showDetails
                collapsible
                detailLabel="View output"
                onViewDetail={() => onOpenToolDetail(group)}
              />
            ))}
          </div>
        )}

        {showArtifactStrip && (
          <div className="cl-tool-stack cl-tool-stack--chips">
            {artifactGroups.map(group => (
              <ToolGroupCard key={group.use.id} group={group} showDetails collapsible />
            ))}
          </div>
        )}

        {showMessageStrip && (
          <div className="cl-tool-stack cl-tool-stack--chips">
            {messageGroups.map(group => (
              <ToolGroupCard key={group.use.id} group={group} showDetails collapsible />
            ))}
          </div>
        )}

        {showTools && standardToolGroups.length > 0 && (
          <div className="cl-tool-stack">
            {standardToolGroups.map(group => {
              const link = agentLink(group);
              return (
                <ToolGroupCard
                  key={group.use.id}
                  group={group}
                  showDetails={showToolDetails}
                  tint={
                    AGENT_TOOLS.has(group.use.name)
                      ? agentTintColor(
                          agentColorOf?.(
                            (group.use.input as Record<string, unknown>).subagent_type as string
                          )
                        )
                      : undefined
                  }
                  detailLabel={link?.label}
                  onViewDetail={link?.onClick}
                />
              );
            })}
          </div>
        )}
      </section>
    </article>
  );
});
