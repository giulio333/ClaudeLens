import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { glob } from 'glob';
import { stripFramingTags } from '../utils';
import { splitPastedContent } from './pasted-content';
import { StampCache, fileStamp, firstFileStamp, treeStamp } from './session-read-cache';
import { readTextFile } from './safe-fs';
import {
  mergeTranscriptExtras,
  parseArtifactPublish,
  parseBashEditDiff,
  parseEditPatch,
  parseSentMessage,
  parseTranscriptExtras,
  rowEffort,
  rowGitBranch,
  withArtifactPublish,
  withBashEditDiff,
  withEditPatch,
  withSentMessage,
} from './transcript-extras';
import type {
  AdvisorConsult,
  ChatContentBlock,
  ChatImage,
  ChatMessage,
  MessageUsage,
  SessionNotice,
} from '../shared/chat-types';

// The message shapes live in the shared module (single definition for main and
// renderer); re-exported here so existing `./session-reader` importers keep
// working unchanged.
export type {
  AdvisorConsult,
  ChatContentBlock,
  ChatMessage,
  MessageUsage,
} from '../shared/chat-types';

/** The advisor's own token spend for this assistant message.
 *
 *  A turn that consults the advisor reports its sub-calls in `usage.iterations`,
 *  one of which is `{ type: 'advisor_message', model, input_tokens, … }` — the
 *  reviewer's spend, which is NOT part of the message-level totals (a consult
 *  turn reads as 4 input tokens while the advisor burned 60k).
 *
 *  The same usage object is repeated verbatim on EVERY row of the assistant
 *  message, so it says nothing about which block it belongs to. With a single
 *  consult in the message that is unambiguous; with two there is no way to split
 *  the pair, and we report nothing rather than show one consult's chip wearing
 *  both. */
function soleAdvisorSpend(
  msg: Record<string, unknown>
): Pick<AdvisorConsult, 'model' | 'inputTokens' | 'outputTokens'> {
  const u = msg.usage as Record<string, unknown> | undefined;
  const iterations = Array.isArray(u?.iterations) ? (u.iterations as unknown[]) : [];
  const advisor = iterations.filter(
    it => !!it && typeof it === 'object' && (it as { type?: string }).type === 'advisor_message'
  ) as Array<Record<string, unknown>>;
  if (advisor.length !== 1) return {};
  const it = advisor[0];
  return {
    model: typeof it.model === 'string' ? it.model : undefined,
    inputTokens: Number(it.input_tokens ?? 0),
    outputTokens: Number(it.output_tokens ?? 0),
  };
}

/** Parse the message-level `usage` block (Anthropic field names) if present. */
function parseUsage(msg: Record<string, unknown>): MessageUsage | undefined {
  const u = msg.usage as Record<string, unknown> | undefined;
  if (!u) return undefined;
  return {
    inputTokens: Number(u.input_tokens ?? 0),
    outputTokens: Number(u.output_tokens ?? 0),
    cacheReadTokens: Number(u.cache_read_input_tokens ?? 0),
    cacheWriteTokens: Number(u.cache_creation_input_tokens ?? 0),
  };
}

// Built-in slash commands (/context, /usage, /clear, …) run with no model turn,
// and Claude Code persists a placeholder assistant message — `<synthetic>` model,
// text "No response requested." — while discarding the command's real output. The
// placeholder carries no information, so we drop it: the live output (which the
// SDK *does* stream) is shown and pinned by the renderer instead.
function isPlaceholderNote(blocks: ChatContentBlock[]): boolean {
  return (
    blocks.length === 1 &&
    blocks[0].type === 'text' &&
    blocks[0].text.trim() === 'No response requested.'
  );
}

function parseContentArray(
  raw: unknown[],
  advisorSpend: Pick<AdvisorConsult, 'model' | 'inputTokens' | 'outputTokens'> = {}
): ChatContentBlock[] {
  const blocks: ChatContentBlock[] = [];

  for (const block of raw) {
    if (!block || typeof block !== 'object') continue;
    const b = block as Record<string, unknown>;

    if (b.type === 'text' && typeof b.text === 'string') {
      if (b.text.trim()) blocks.push({ type: 'text', text: b.text });
    } else if (b.type === 'thinking') {
      // Mirror the text handling: skip empty/whitespace-only thinking blocks so
      // they don't survive as zero-content entries that defeat the empty-message
      // filter downstream.
      if (typeof b.thinking === 'string' && b.thinking.trim()) {
        blocks.push({ type: 'thinking', thinking: b.thinking });
      }
    } else if (b.type === 'tool_use') {
      blocks.push({
        type: 'tool_use',
        id: String(b.id ?? ''),
        name: String(b.name ?? 'tool'),
        input: (b.input as Record<string, unknown>) ?? {},
      });
    } else if (b.type === 'image') {
      // A pasted screenshot, or the image a Read of a `.png` returned when the
      // harness lifted it onto the user row. Kept as it is: the renderer
      // draws it from the base64, there is no file to point at.
      const image = parseImage(b);
      if (image) blocks.push({ type: 'image', ...image });
    } else if (b.type === 'tool_result') {
      const images = Array.isArray(b.content) ? imagesIn(b.content as unknown[]) : [];
      const content =
        typeof b.content === 'string'
          ? b.content
          : Array.isArray(b.content)
            ? (b.content as Array<unknown>)
                .map(c => {
                  // Nel formato Anthropic gli elementi possono essere stringhe
                  // semplici (`["text"]`) o anche `null`: senza guardia sul tipo
                  // l'accesso a `c.type` lancerebbe TypeError, scartando l'intero
                  // messaggio dal try/catch per-riga.
                  if (typeof c === 'string') return c;
                  if (c && typeof c === 'object') {
                    const block = c as { type?: string; text?: string; tool_name?: string };
                    return block.type === 'tool_reference' && block.tool_name
                      ? `→ ${block.tool_name}`
                      : (block.text ?? '');
                  }
                  return '';
                })
                .join('\n')
            : '';
      blocks.push({
        type: 'tool_result',
        toolUseId: String(b.tool_use_id ?? ''),
        content,
        isError: Boolean(b.is_error),
        ...(images.length ? { images } : {}),
      });
    } else if (b.type === 'advisor_tool_result') {
      // The consult's completion. Its payload is `advisor_redacted_result` —
      // an encrypted string — so there is no advice to render and we keep only
      // the fact of the consult. Keyed off `tool_use_id`, never off a name: the
      // result block carries none, and other server tools (web search/fetch)
      // produce `server_tool_use` blocks we must not swallow.
      blocks.push({ type: 'advisor', id: String(b.tool_use_id ?? ''), ...advisorSpend });
    }
  }

  return blocks;
}

/** The base64 of an `image` block, or null when it carries something else
 *  (the API also accepts a `url` source, which Claude Code never writes). */
function parseImage(b: Record<string, unknown>): ChatImage | null {
  const source = b.source as { type?: unknown; media_type?: unknown; data?: unknown } | undefined;
  if (!source || source.type !== 'base64' || typeof source.data !== 'string' || !source.data) {
    return null;
  }
  return {
    mediaType: typeof source.media_type === 'string' ? source.media_type : 'image/png',
    data: source.data,
  };
}

/** The images inside a tool_result's content array, in order. */
function imagesIn(items: unknown[]): ChatImage[] {
  const out: ChatImage[] = [];
  for (const c of items) {
    if (!c || typeof c !== 'object') continue;
    const block = c as Record<string, unknown>;
    if (block.type !== 'image') continue;
    const image = parseImage(block);
    if (image) out.push(image);
  }
  return out;
}

// Normalizza un content stringa (messaggi user testuali) in blocchi.
// Preserva i tag noti del flow Claude Code command così il frontend può
// renderizzarli come card dedicata; altrimenti rimuove solo i tag di framing
// noti (caveat, ecc.) lasciando intatta la prosa con `<`/`>` da codice (#93).
// In un prompt utente ogni testo incollato diventa un blocco suo; un assistant
// che cita il tag `<pasted_content>` resta com'è.
function parseStringContent(rawContent: string, role: string): ChatContentBlock[] {
  const isCommand = /<(command-name|local-command-stdout)\b/.test(rawContent);
  if (isCommand) return [{ type: 'text', text: rawContent }];
  if (role === 'user') return splitPastedContent(rawContent, stripFramingTags);
  const stripped = stripFramingTags(rawContent).trim();
  if (!stripped) return [];
  return [{ type: 'text', text: stripped }];
}

/** `tool_use_id` of the consult a raw content array OPENS, if any.
 *
 *  The `server_tool_use` row renders nothing on its own — the chip rides the
 *  result block — but its timestamp is the only place the consult's start time
 *  exists, so the readers keep it to compute how long the reviewer took. Matched
 *  by name here (a `server_tool_use` is also how web search/fetch are recorded). */
function advisorStartId(rawContent: unknown): string | null {
  if (!Array.isArray(rawContent)) return null;
  for (const block of rawContent) {
    if (!block || typeof block !== 'object') continue;
    const b = block as Record<string, unknown>;
    if (b.type === 'server_tool_use' && b.name === 'advisor') return String(b.id ?? '');
  }
  return null;
}

/** Fill each advisor block's wall time from the row that opened its consult.
 *  Both blocks belong to one assistant message but are persisted — and returned
 *  by the SDK — as separate rows, so the pairing can only happen at stream
 *  level. A message mapped alone (the live stream) simply has no duration. */
function fillAdvisorDurations(msg: ChatMessage, startedAt: Map<string, string>): void {
  for (const block of msg.content) {
    if (block.type !== 'advisor') continue;
    const start = startedAt.get(block.id);
    if (!start) continue;
    const seconds = (Date.parse(msg.timestamp) - Date.parse(start)) / 1000;
    if (Number.isFinite(seconds) && seconds >= 0) block.durationSeconds = Math.round(seconds);
  }
}

export interface ReadChatOptions {
  // I file dei subagent (`subagents/agent-*.jsonl`) hanno ogni riga con
  // isSidechain=true: per leggerne il transcript interno occorre NON saltarli.
  includeSidechain?: boolean;
}

/** I dati che stanno sulla RIGA (`toolUseResult`) e non dentro `message`,
 *  attaccati al blocco di risultato a cui appartengono: il diff di un comando
 *  Bash, gli hunk di un `Edit`/`Write`, la pagina di una publish dell'`Artifact`
 *  tool, la consegna di una `SendMessage`. Non fa copie dei blocchi quando la
 *  riga non porta niente, che è ogni riga tranne una manciata.
 *
 *  Esportata per lo stream della chat (`chat-stream.ts`): l'SDK manda lo
 *  stesso oggetto come `tool_use_result`, e le due letture devono leggerlo con
 *  le stesse regole — un parse solo. */
export function withToolUseResult(
  blocks: ChatContentBlock[],
  toolUseResult: unknown
): ChatContentBlock[] {
  const bashEditDiff = parseBashEditDiff(toolUseResult);
  const patch = parseEditPatch(toolUseResult);
  const artifact = parseArtifactPublish(toolUseResult);
  const sent = parseSentMessage(toolUseResult);
  let out = blocks;
  if (bashEditDiff) out = withBashEditDiff(out, bashEditDiff);
  if (patch) out = withEditPatch(out, patch);
  if (artifact) out = withArtifactPublish(out, artifact);
  if (sent) out = withSentMessage(out, sent);
  return out;
}

export function readChatSession(filePath: string, options: ReadChatOptions = {}): ChatMessage[] {
  if (!existsSync(filePath)) return [];

  try {
    return parseChatSessionText(readFileSync(filePath, 'utf-8'), options);
  } catch (error) {
    console.error(`Errore leggendo sessione chat ${filePath}: ${error}`);
    return [];
  }
}

/** The note text for a compaction, from what its `compact_boundary` recorded —
 *  the row on disk or the event in the live stream. `/compact` emits no
 *  assistant turn, so this is all the user sees of what the command did. */
export function compactBoundaryNote(preTokens?: number, trigger?: string): string {
  return `Context compacted${preTokens ? ` — was ~${preTokens.toLocaleString('en-US')} tokens` : ''}${
    trigger ? ` (${trigger})` : ''
  }.`;
}

/** The marker for the `compact_boundary` row on disk (camelCase, unlike the
 *  stream's `compact_metadata.pre_tokens`). */
function compactionNotice(boundary: Record<string, unknown>): SessionNotice {
  const meta = boundary.compactMetadata as Record<string, unknown> | undefined;
  const preTokens = typeof meta?.preTokens === 'number' ? meta.preTokens : undefined;
  const trigger = typeof meta?.trigger === 'string' ? meta.trigger : undefined;
  return { kind: 'compaction', text: compactBoundaryNote(preTokens, trigger) };
}

// What Claude Code wraps the summary in for the model: an opening that says the
// session goes on, the tools used before it and a `Summary:` header; after it,
// the instructions to carry on without a recap.
const SUMMARY_HEAD =
  /^(This session is being continued from a previous conversation|<tools-used-before-summary>|Summary:\s*$)/;
const SUMMARY_TAIL =
  /^(If you need specific details from before compaction|Continue the conversation from where it left off|The messages after this summary are)/;

/** The summary a compaction wrote, as a reader wants it: the row's text with the
 *  harness's lines trimmed off both ends — only the ends, since a summary of a
 *  session about compaction may quote them. */
export function compactSummaryBody(content: unknown): string | undefined {
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .map(b => (b?.type === 'text' && typeof b.text === 'string' ? b.text : ''))
            .join('\n')
        : '';
  const lines = text.split('\n');
  const harness = (line: string, marks: RegExp) => !line.trim() || marks.test(line);
  let start = 0;
  while (start < lines.length && harness(lines[start], SUMMARY_HEAD)) start++;
  let end = lines.length;
  while (end > start && harness(lines[end - 1], SUMMARY_TAIL)) end--;
  return lines.slice(start, end).join('\n') || undefined;
}

/**
 * The line-by-line half of `readChatSession`, over text already in memory.
 *
 * Exported because `session-search` reads each transcript ONCE — raw, for its
 * cheap substring reject — and must parse the survivors from that same string
 * rather than opening the file a second time. Sharing the function (instead of
 * the search growing its own line loop) is what keeps the two from drifting on
 * the rules that decide what a message even IS here: meta and sidechain lines
 * skipped, the `No response requested.` placeholder dropped, uuid-deduped
 * sdk-cli/cli rewrites collapsed, and the advisor consult timing filled in. A
 * search that applied a different set would quote text the transcript view then
 * refuses to show.
 */
export function parseChatSessionText(raw: string, options: ReadChatOptions = {}): ChatMessage[] {
  const messages: ChatMessage[] = [];
  // Una sessione ripresa in modalità headless (`claude -p --resume`, lanciato
  // da ClaudeLens) e poi riaperta nella CLI interattiva riscrive lo stesso
  // range di righe nel `.jsonl` con `uuid`/`timestamp` identici (cambia solo
  // `entrypoint`: "sdk-cli" → "cli"). Senza dedup il transcript mostra ogni
  // turno due volte e le key React duplicate rompono la riconciliazione.
  const seenUuids = new Set<string>();
  // `server_tool_use` id → timestamp of the row that opened an advisor consult.
  const advisorStartedAt = new Map<string, string>();
  // `compact_boundary` uuid → its marker, for the summary row hung under it.
  const compactions = new Map<string, SessionNotice>();

  const lines = raw.split('\n').filter(l => l.trim());

  for (const line of lines) {
    try {
      const json = JSON.parse(line) as Record<string, unknown>;

      if (json.type === 'system' && json.subtype === 'compact_boundary') {
        compactions.set(String(json.uuid ?? ''), compactionNotice(json));
        continue;
      }
      // Salta righe non-chat
      if (json.type !== 'user' && json.type !== 'assistant') continue;
      // Salta messaggi di sistema/meta
      if (json.isMeta === true) continue;
      // Salta sidechain (subagent internals) salvo lettura esplicita del transcript
      if (json.isSidechain === true && !options.includeSidechain) continue;

      // Il riassunto che Claude Code scrive a una compaction è per il modello,
      // non per chi legge: una riga `user` senza `isMeta`, che disegnata come
      // messaggio sembrava scritta dall'utente. Al suo posto, il marcatore.
      if (json.isCompactSummary === true) {
        const uuid = String(json.uuid ?? '');
        if (uuid && seenUuids.has(uuid)) continue;
        if (uuid) seenUuids.add(uuid);
        const boundary = compactions.get(String(json.parentUuid ?? '')) ?? compactionNotice({});
        const summary = compactSummaryBody(
          (json.message as Record<string, unknown> | undefined)?.content
        );
        const notice = summary ? { ...boundary, summary } : boundary;
        messages.push({
          uuid,
          role: 'user',
          timestamp: String(json.timestamp ?? ''),
          content: [{ type: 'text', text: notice.text }],
          notice,
        });
        continue;
      }

      const msg = json.message as Record<string, unknown> | undefined;
      if (!msg) continue;

      const role = msg.role as 'user' | 'assistant';
      if (role !== 'user' && role !== 'assistant') continue;

      const aborted = role === 'assistant' && json.isAbortedMidStream === true;
      const rawContent = msg.content;
      let blocks: ChatContentBlock[] = [];

      if (typeof rawContent === 'string') {
        blocks = parseStringContent(rawContent, role);
      } else if (Array.isArray(rawContent)) {
        const startId = advisorStartId(rawContent);
        if (startId) advisorStartedAt.set(startId, String(json.timestamp ?? ''));
        blocks = parseContentArray(rawContent, soleAdvisorSpend(msg));
      }

      if (blocks.length === 0 && !aborted) continue;
      // Salta il placeholder "No response requested." dei comandi locali.
      if (role === 'assistant' && isPlaceholderNote(blocks)) continue;

      // Scarta i duplicati esatti per uuid (vedi nota su sdk-cli/cli sopra).
      // Gli uuid vuoti non vengono deduplicati per non collassare righe
      // distinte che ne fossero prive.
      const uuid = String(json.uuid ?? '');
      if (uuid && seenUuids.has(uuid)) continue;
      if (uuid) seenUuids.add(uuid);

      const message: ChatMessage = {
        uuid,
        role,
        timestamp: String(json.timestamp ?? ''),
        model: msg.model as string | undefined,
        // Row-level, like `effort`: what the tool returned sits on
        // `toolUseResult`, beside `message`, so here it is free — the SDK read,
        // which gets only `message`, recovers it in a second pass
        // (`transcript-extras`), and the live stream gets it as `tool_use_result`.
        content: withToolUseResult(blocks, json.toolUseResult),
        usage: parseUsage(msg),
        ...(aborted && { aborted: true }),
        // Row-level, not `message`-level: free here, recovered by a second pass
        // on the SDK path (see `transcript-extras`).
        effort: rowEffort(json),
        // Assistant rows only, as in the second pass (see `ChatMessage.gitBranch`).
        gitBranch: role === 'assistant' ? rowGitBranch(json) : undefined,
      };
      fillAdvisorDurations(message, advisorStartedAt);
      messages.push(message);
    } catch {
      // riga non-JSON
    }
  }

  return messages;
}

// ──────────────────────────────────────────────────────────────────────────
// POC — lettura dello storico via Agent SDK (`getSessionMessages`) invece del
// parsing diretto del JSONL. Restituisce lo stesso `ChatMessage[]` (riusa
// `parseContentArray`/`parseStringContent`), quindi la UI è invariata. L'SDK
// ricostruisce la catena canonica via `parentUuid` (ordine corretto sui fork,
// dedup sdk-cli/cli, stitching dei resume) ed espone `timestamp`/`model`/`usage`
// nativi — ma TRONCA alla compaction (perde la storia pre-`/compact`).
// L'SDK è ESM-only: caricato con `import()` dinamico dal main CommonJS.
// ──────────────────────────────────────────────────────────────────────────
// Forma minima di un SDKSessionMessage (il tipo dell'SDK è ESM-only e `message`
// è `unknown`); `timestamp` esiste a runtime ma non nel tipo dichiarato.
export type SdkSessionMessage = {
  type: string;
  uuid?: string;
  message?: unknown;
  timestamp?: string;
  is_meta?: boolean;
  aborted?: true;
};

// Mapping di un singolo SDK message → ChatMessage, riusando lo stesso parsing dei
// blocchi del reader da file. Restituisce null per i messaggi non-chat o vuoti.
// Usato sia dalla lettura storica (mapSdkMessagesToChat) sia, in tempo reale, dal
// chat-runner che inoltra ogni messaggio appena l'SDK lo emette nello stream.
export function mapSdkMessageToChat(m: SdkSessionMessage): ChatMessage | null {
  if (m.type !== 'user' && m.type !== 'assistant') return null;
  const msg = m.message as Record<string, unknown> | undefined;
  if (!msg) return null;

  const aborted = m.type === 'assistant' && m.aborted === true;
  const rawContent = msg.content;
  let blocks: ChatContentBlock[] = [];
  if (typeof rawContent === 'string') blocks = parseStringContent(rawContent, m.type);
  else if (Array.isArray(rawContent)) blocks = parseContentArray(rawContent, soleAdvisorSpend(msg));
  if (blocks.length === 0 && !aborted) return null;
  // Drop the local-command placeholder (see isPlaceholderNote). The live output
  // streamed for the same turn is a distinct, real message and is kept.
  if (m.type === 'assistant' && isPlaceholderNote(blocks)) return null;

  // Built-in slash commands (/context, /usage, …) stream their output as a
  // `<synthetic>`-model assistant message that the SDK emits WITHOUT a timestamp
  // (verified against the live stream). An empty timestamp renders as "Invalid
  // Date" downstream, so fall back to now — for a live-streamed message that is
  // its emission time, which is what we want to show.
  return {
    uuid: String(m.uuid ?? ''),
    role: m.type,
    timestamp: String(m.timestamp ?? '') || new Date().toISOString(),
    model: msg.model as string | undefined,
    content: blocks,
    usage: parseUsage(msg),
    ...(aborted && { aborted: true }),
  };
}

// Mapping condiviso SessionMessage[] (SDK) → ChatMessage[]. Usato sia per il
// transcript principale sia per quelli dei sub-agenti.
function mapSdkMessagesToChat(raw: SdkSessionMessage[]): ChatMessage[] {
  const messages: ChatMessage[] = [];
  // The row that opens an advisor consult maps to nothing (it has no renderable
  // block), so its timestamp is collected here before it is dropped.
  const advisorStartedAt = new Map<string, string>();
  for (const m of raw) {
    const content = (m.message as Record<string, unknown> | undefined)?.content;
    const startId = advisorStartId(content);
    if (startId) advisorStartedAt.set(startId, String(m.timestamp ?? ''));
    const mapped = mapSdkMessageToChat(m);
    if (!mapped) continue;
    fillAdvisorDurations(mapped, advisorStartedAt);
    messages.push(mapped);
  }
  return messages;
}

/**
 * Where a session's transcripts live on disk, so a read can be narrowed and
 * change-detected. Both fields are optional: with neither, the readers behave
 * exactly as before (search every project, never cache).
 */
export interface SessionSource {
  /** `~/.claude/projects/<hash>` — used to fingerprint the transcript files. */
  projectDir?: string;
  /**
   * The project's REAL cwd, which is what the SDK's `dir` option wants (verified
   * against the SDK: `dir` has `listSessions({ dir })` semantics, so passing
   * `~/.claude/projects/<hash>` finds nothing). Use `resolveRealPath`.
   */
  cwd?: string;
}

/** The two places Claude Code puts a session transcript, in the order
 *  `cost-tracker`'s `findSessionFiles` and `findSessionFile` below probe them. */
function transcriptCandidates(projectDir: string, sessionId: string): string[] {
  return [
    join(projectDir, `${sessionId}.jsonl`),
    join(projectDir, 'sessions', `${sessionId}.jsonl`),
  ];
}

/** The session's transcript on disk, or `null` when neither layout holds it.
 *  Probed in the same order as `sessionTranscriptStamp`, so the file we read the
 *  SDK-invisible rows from is the file whose stamp invalidates that read. */
async function firstExistingTranscript(
  projectDir: string,
  sessionId: string
): Promise<string | null> {
  for (const candidate of transcriptCandidates(projectDir, sessionId)) {
    if (await fileStamp(candidate)) return candidate;
  }
  return null;
}

/** `subagents/` sidecar dir of a session, whose tree feeds the sub-agent readers. */
export function subagentsDirFor(projectDir: string, sessionId: string): string {
  return join(projectDir, sessionId, 'subagents');
}

/** Change fingerprint of a session's own transcript; `null` when we don't know
 *  where it is (no `projectDir`, or the file isn't in either usual place), which
 *  disables caching for that read rather than risking a stale transcript. */
export async function sessionTranscriptStamp(
  sessionId: string,
  source: SessionSource
): Promise<string | null> {
  if (!source.projectDir) return null;
  return firstFileStamp(transcriptCandidates(source.projectDir, sessionId));
}

/** Cache key. Scoped by project dir as well as id so an entry can never be
 *  reused across projects — a transcript moved between project dirs (by hand,
 *  or by the duplicate merge ClaudeLens used to offer) keeps its mtime, which
 *  would otherwise look unchanged. */
export function sessionCacheKey(sessionId: string, source: SessionSource): string {
  return `${source.projectDir ?? ''}\u0000${sessionId}`;
}

/**
 * The cwds whose `dir` hint has been OBSERVED to work: a scoped read for it came
 * back non-empty at least once, so the SDK does resolve it to a project dir that
 * holds our sessions.
 *
 * This is what lets an empty scoped read be believed instead of retried (see
 * `canTrustEmptyScoped`). It is deliberately empirical rather than derived —
 * checking `pathToHash(cwd) === basename(projectDir)` would bake in an
 * assumption about how the SDK turns a `dir` into a project dir, and being
 * wrong there would HIDE a transcript. An observation cannot be wrong about the
 * only thing we ask of it.
 *
 * The naming rule itself is now known (`encodeProjectHash` in `electron/utils.ts`
 * folds EVERY non-alphanumeric character, not just '/' and '.'), but the reason
 * to keep this check empirical stands: there the rule can only *prefer* one cwd
 * over another and a miss costs nothing, whereas here a miss hides a session.
 */
const verifiedCwds = new Set<string>();

/** How many reads fell back to the cross-project scan. Diagnostics only, but it
 *  is what the tests assert on: "this read did NOT pay the unscoped scan" has no
 *  other observable signature. */
let unscopedRetries = 0;

export function markScopeVerified(cwd: string | undefined, gotResults: boolean): void {
  if (cwd && gotResults) verifiedCwds.add(cwd);
}

export function noteUnscopedRetry(): void {
  unscopedRetries++;
}

/**
 * Can an empty scoped read be taken at face value, instead of retried without
 * `dir`? Only with two pieces of evidence, both observed:
 *
 *  - the hint has already produced results for this cwd (`verifiedCwds`);
 *  - the source we fingerprinted really is under `projectDir` — a non-null
 *    stamp — so the scoped and the unscoped read are looking at the same files.
 *
 * Anything short of that retries: the hint must only ever save work, never hide
 * a transcript. Getting this right matters because the common case IS the empty
 * one — most sessions have no sub-agents, so `listSubagents` legitimately
 * returns [] and the retry would pay the full ~38 ms cross-project scan on every
 * flush of a live session, which is the exact cost this cache exists to remove.
 */
export function canTrustEmptyScoped(source: SessionSource, stamp: string | null): boolean {
  return stamp !== null && !!source.cwd && verifiedCwds.has(source.cwd);
}

/**
 * `getSessionMessages`, narrowed to one project when the cwd is known.
 *
 * Without `dir` the SDK scans EVERY project dir under ~/.claude to locate the
 * id — measured at ~38 ms of the ~74 ms total on a registry of 150 projects.
 * A wrong `dir` makes the SDK return an empty array rather than raise, and
 * `resolveRealPath` falls back to a lossy hash→path inversion when no transcript
 * carries an authoritative cwd, so an empty narrowed read is retried unscoped
 * unless the scope is already proven. The hint can then only ever save work,
 * never hide a transcript.
 */
async function getSessionMessagesScoped(
  sessionId: string,
  source: SessionSource,
  stamp: string | null
): Promise<SdkSessionMessage[]> {
  const sdk = await import('@anthropic-ai/claude-agent-sdk');
  if (source.cwd) {
    const scoped = (await sdk.getSessionMessages(sessionId, {
      dir: source.cwd,
    })) as SdkSessionMessage[];
    markScopeVerified(source.cwd, scoped.length > 0);
    if (scoped.length > 0 || canTrustEmptyScoped(source, stamp)) return scoped;
  }
  noteUnscopedRetry();
  return (await sdk.getSessionMessages(sessionId, {})) as SdkSessionMessage[];
}

// Bound 4: ChatView is keyed per filename so one session is focused at a time,
// but `sessions:getSubagents` shares this cache (it derives the dispatch prompts
// from the parent transcript) and Mission Control can have a second session in
// view, so a bound of 2 thrashes as soon as three are in play — and a thrash
// here costs a whole re-read. Each entry is a mapped transcript, so the ceiling
// stays a handful of them rather than growing with history size.
const chatCache = new StampCache<ChatMessage[]>(4);

/**
 * I messaggi di chat che stanno nel file ma che la lettura SDK non ha
 * restituito, rimessi al loro posto cronologico.
 *
 * `getSessionMessages` non legge il file riga per riga: ricostruisce UNA catena
 * risalendo i `parentUuid` fra righe di chat, e tutto ciò che non sta su quella
 * catena non esiste per lei. Basta una riga non-chat in mezzo perché il resto
 * della conversazione le diventi invisibile: su un transcript osservato una
 * riga `user` vuota aveva due figli — il ramo morto `isMeta` "Continue from
 * where you left off." / "No response requested." e un `attachment`
 * (`total_tokens_reminder`) sotto cui proseguiva la conversazione vera. L'SDK
 * ha seguito il ramo morto e ha restituito 86 righe su 234: in ClaudeLens la
 * sessione mostrava il primo messaggio dell'utente e le sole tool call, con
 * tutte le risposte sparite. Stessa perdita, per la stessa ragione, sulla
 * storia precedente a un `/compact`.
 *
 * Il recupero è per `uuid`, non per contenuto: una riga che l'SDK ha già dato
 * non può tornare due volte, e una che ha scartato di proposito (placeholder,
 * `isMeta`, sidechain) resta fuori perché `parseChatSessionText` applica le
 * stesse regole.
 */
function withRowsTheSdkChainMissed(messages: ChatMessage[], raw: string): ChatMessage[] {
  const seen = new Set(messages.map(m => m.uuid).filter(Boolean));
  const missed: ChatMessage[] = [];
  const interrupted = new Set<string>();
  for (const row of parseChatSessionText(raw)) {
    if (!row.uuid) continue;
    if (!seen.has(row.uuid)) missed.push(row);
    else if (row.aborted) interrupted.add(row.uuid);
  }
  // The SDK's history API returns the inner message, without the row's interrupt flag.
  const restored = interrupted.size
    ? messages.map<ChatMessage>(msg =>
        msg.role === 'assistant' && interrupted.has(msg.uuid) ? { ...msg, aborted: true } : msg
      )
    : messages;
  if (missed.length === 0) return restored;

  // Entrambe le liste sono già in ordine cronologico: un merge lineare basta.
  const merged: ChatMessage[] = [];
  let next = 0;
  for (const msg of restored) {
    while (next < missed.length && missed[next].timestamp <= msg.timestamp) {
      merged.push(missed[next++]);
    }
    merged.push(msg);
  }
  while (next < missed.length) merged.push(missed[next++]);
  return merged;
}

export async function readChatSessionViaSdk(
  sessionId: string,
  source: SessionSource = {}
): Promise<ChatMessage[]> {
  const stamp = await sessionTranscriptStamp(sessionId, source);
  return chatCache.read(sessionCacheKey(sessionId, source), stamp, async () => {
    // Since SDK 0.3.293 the read also returns the `isMeta` rows that carry an
    // `origin` — a message from another session or agent, and a
    // `queued_command` turned into one under a synthetic uuid. The second pass
    // below already puts those back from the file, drawn from `origin.body`, so
    // mapping them here too showed each message twice, once wrapped in the
    // preamble written for Claude. The sub-agent reads keep them: they have no
    // second pass, and their `isMeta` rows were drawn before as well.
    const sdkRows = await getSessionMessagesScoped(sessionId, source, stamp);
    const messages = mapSdkMessagesToChat(sdkRows.filter(m => m.is_meta !== true));
    // `getSessionMessages` returns chat rows only, and only those on the one
    // parent chain it walks, so a second pass over the same file recovers what
    // it cannot see: the messages typed mid-turn (#245), the skill expansion
    // that identifies a `/foo` skill (#246) and the chat rows its chain missed
    // (see `withRowsTheSdkChainMissed`). It rides this cache entry, whose stamp
    // is that very file's `size:mtimeMs` — a new row there invalidates all of
    // them together. Without a `projectDir` we don't know which file the SDK
    // read, so the read stays SDK-only rather than guessing.
    const transcript = source.projectDir
      ? await firstExistingTranscript(source.projectDir, sessionId)
      : null;
    if (!transcript) return messages;
    let raw: string;
    try {
      raw = await readTextFile(transcript);
    } catch {
      return messages;
    }
    return mergeTranscriptExtras(
      withRowsTheSdkChainMissed(messages, raw),
      parseTranscriptExtras(raw)
    );
  });
}

// Transcript interno di un sub-agente via SDK (`getSubagentMessages`), in luogo
// della lettura diretta del file `subagents/agent-*.jsonl`.
//
// Keyed on the WHOLE `subagents/` tree, not the one agent's file: the SDK doesn't
// expose which file backs an agentId (a teammate's is `agent-a<name>-*.jsonl`,
// a workflow's is nested under `workflows/<runId>/`), so guessing it risks
// serving a stale transcript. Stamping the tree over-invalidates a little —
// another agent's append misses this one's entry — and never goes stale.
const subagentTranscriptCache = new StampCache<ChatMessage[]>(4);

export async function readSubagentTranscriptViaSdk(
  sessionId: string,
  agentId: string,
  source: SessionSource = {}
): Promise<ChatMessage[]> {
  const stamp = source.projectDir
    ? await treeStamp(subagentsDirFor(source.projectDir, sessionId))
    : null;
  // An empty tree stamp is "no files under subagents/", which is presence
  // evidence of nothing — so it must not license trusting an empty scoped read.
  const presence = stamp ? stamp : null;
  const key = `${sessionCacheKey(sessionId, source)}\u0000${agentId}`;
  return subagentTranscriptCache.read(key, stamp, async () => {
    const sdk = await import('@anthropic-ai/claude-agent-sdk');
    if (source.cwd) {
      const scoped = (await sdk.getSubagentMessages(sessionId, agentId, {
        dir: source.cwd,
      })) as SdkSessionMessage[];
      markScopeVerified(source.cwd, scoped.length > 0);
      if (scoped.length > 0 || canTrustEmptyScoped(source, presence)) {
        return mapSdkMessagesToChat(scoped);
      }
    }
    noteUnscopedRetry();
    const raw = (await sdk.getSubagentMessages(sessionId, agentId, {})) as SdkSessionMessage[];
    return mapSdkMessagesToChat(raw);
  });
}

/** Test/diagnostics hook: proves an unchanged transcript is served without a
 *  read, and that a proven `dir` scope spares the cross-project scan. */
export function getSessionReadCacheStats() {
  return {
    chat: chatCache.stats(),
    subagentTranscript: subagentTranscriptCache.stats(),
    unscopedRetries,
  };
}

export function resetSessionReadCache(): void {
  chatCache.reset();
  subagentTranscriptCache.reset();
  verifiedCwds.clear();
  unscopedRetries = 0;
}

export async function findSessionFile(
  projectPath: string,
  filename: string
): Promise<string | null> {
  const sessionsDir = join(projectPath, 'sessions');
  const inSessions = join(sessionsDir, filename);
  if (existsSync(inSessions)) return inSessions;

  const inRoot = join(projectPath, filename);
  if (existsSync(inRoot)) return inRoot;

  // Fallback: cerca ricorsivamente
  const found = await glob(`**/${filename}`, { cwd: projectPath, absolute: true });
  return found[0] ?? null;
}
