// What ClaudeLens knows about Claude Code's transcript format.
//
// This file is the census oracle: `transcript-census.mjs` diffs the shapes it
// finds in `~/.claude/projects/**/*.jsonl` against the decisions recorded here,
// and reports only what neither side accounts for. It is hand-maintained on
// purpose — grepping the source for a row type produces false positives
// everywhere (`'user'` is a chat role, an IPC namespace and a directory name),
// so "do we read this?" is a decision a human makes once and writes down.
//
// A shape that appears here has been looked at. It gets one of four verdicts:
//
//   read     — a module consumes it. `by` names the module, so a report can say
//              where a changed field would land.
//   ignored  — deliberately not read, with the reason. Harness bookkeeping that
//              carries nothing a transcript viewer would show belongs here.
//   candidate— not read, and it probably should be. These stay in the report as
//              a standing backlog: they are known, so they are not *drift*, but
//              they are not settled either.
//   unknown  — looked at, and the rows did not say enough to decide. Say what
//              you saw and what would settle it.
//
// `unknown` exists because the first three forced a choice between guessing and
// letting a finding return identically forever. A shape whose only evidence is
// its name and an opaque payload is not `ignored` — every `ignored` above names
// what the thing *is*, and none of them says "it had no fields". Nor is it a
// `candidate`, which claims the app could use it. Recording it as `unknown`
// stops it being re-reported as fresh drift while keeping it visible as an open
// question, which is what it actually is.
//
// A shape with no entry at all is drift: Claude Code started writing something
// new. That is the whole signal this file exists to produce, so resist the urge
// to pre-populate it with guesses — an entry means someone looked.

/** Verdict helpers, so the tables below read as prose. */
const read = by => ({ verdict: 'read', by });
const ignored = reason => ({ verdict: 'ignored', reason });
const candidate = note => ({ verdict: 'candidate', note });
/**
 * Looked at, not decidable. `note` says what was seen and what would settle it.
 *
 * Exported, unlike its three siblings, because no undecidable shape is on record
 * yet — the tables below use the other three. The export is what keeps it from
 * reading as dead code, and it lets the test that pins the verdict's behaviour
 * build one with this helper instead of hand-rolling the shape.
 */
export const unknown = note => ({ verdict: 'unknown', note });

/**
 * Top-level `type` of a `.jsonl` row.
 * Census axis: `rowType`.
 */
export const ROW_TYPES = {
  // ── read ────────────────────────────────────────────────────────────────
  user: read('session-reader'),
  assistant: read('session-reader'),
  'queue-operation': read('transcript-extras'),

  // ── ignored ─────────────────────────────────────────────────────────────
  'atis-latch': ignored('CLI-internal latch for the away-summary feature; no user-visible content'),
  'bridge-session': ignored(
    'links a session to a remote bridge; a transport detail, not transcript content'
  ),
  'artifact-comment-monitor': ignored('bookkeeping for the artifact comment watcher'),
  'artifact-autoreact-ledger': ignored('bookkeeping for artifact auto-replies'),
  'history-suppression': ignored(
    'marks rows the CLI hides from its own history recall; the transcript view shows the rows themselves'
  ),
  'file-history-delta': ignored(
    'incremental companion of file-history-snapshot; superseded by the snapshot'
  ),
  'last-prompt': ignored('duplicate of the most recent user row, kept for the CLI prompt recall'),
  mode: ignored(
    'transient CLI input mode (normal/plan/bash); permission-mode carries the part that matters'
  ),
  'agent-color': ignored('cosmetic: the color the CLI paints a subagent label'),

  // ── candidate ───────────────────────────────────────────────────────────
  system: candidate(
    'subtypes turn_duration/stop_hook_summary/local_command carry per-turn timing and hook output the transcript view has no way to show today'
  ),
  'ai-title': candidate(
    'the model-generated session title; the session list derives its own instead'
  ),
  'custom-title': candidate('a title the user set by hand — should win over the derived one'),
  'permission-mode': candidate(
    'records when a session switched to plan/acceptEdits/bypass; would explain why a turn ran without prompts'
  ),
  'file-history-snapshot': candidate(
    'the file states a session touched; the raw material for a per-session diff view'
  ),
  'agent-name': candidate(
    'names a subagent run; the subagent reader labels from the transcript path instead'
  ),
  'cost-state': candidate(
    "the CLI's own running cost total — a cross-check for cost-tracker's recomputation"
  ),
  relocated: candidate(
    'a project directory that moved; duplicate-detector guesses at this from path shape'
  ),
  // Was a candidate: "the worktree a session ran in". Stamped on the next
  // assistant turn when the snapshot changes (Mission Control's branch card).
  'worktree-state': read('transcript-extras'),
  'pr-link': candidate('a PR the session opened'),
  'frame-link': candidate('a linked frame/artifact URL'),
  'continued-in': candidate(
    'the session that continues this one after a /clear or compaction — the missing edge for a session chain view'
  ),
  attachment: candidate('a wrapper row: see ATTACHMENT_TYPES for the per-subtype verdicts'),

  // Not a row type Claude Code writes — the census's own name for a
  // `subagents/agent-*.meta.json`, which is one flat object per sub-agent run
  // rather than a stream of rows. It sits in ROW_TYPES so its fields get walked
  // and triaged like everything else.
  'fork-context-ref': ignored(
    "the first row of a fork's (`/subtask`) transcript: names the parent session. The fork is recognised from its sidecar's `isFork` (subagents-reader), so this row adds nothing"
  ),
  'dev-mods': ignored(
    'a bare `{type, folder, sessionId}` pointer to a dev-mods folder; no conversation content'
  ),
  'agent-meta': candidate(
    'the sub-agent sidecar. `teams-reader` reads it, but only when taskKind is "in_process_teammate" — 1 of the 35 on disk; for the rest nothing reads it at all. See FIELDS for agentType'
  ),

  // ── 2.1.294 → 2.1.336 ───────────────────────────────────────────────────
  // A wire log of every API request, content-addressed: a request row points at
  // its shape and at the message blobs it sent. Together they rebuild exactly
  // what went over the wire; the transcript rows already carry what the view
  // draws, so none of the three is walked.
  'api-request': ignored(
    'one per API request: params (model, betas, max_tokens, thinking, effort), cache-control breakpoints, the shapeHash of its system prompt and tools, and the hashes of the message blobs it sent on top of a `base` request. The assistant row the request produced carries the model and effort the view shows'
  ),
  'api-request-blob': ignored(
    'a message as it was sent, stored once per content hash and referenced by api-request rows — the wire copy of rows the transcript already holds as user, assistant and attachment rows, each with its own verdict'
  ),
  'api-request-shape': ignored(
    'the system prompt and tool list of a request, stored once per shapeHash. The same question `prompt_snapshot` answers, and that attachment is the candidate; a "what prompt did this turn run with" view would compare the two then, not now'
  ),
  'session-owner': ignored(
    'the accountUuid and organizationUuid a session ran under, rewritten as the session goes (1,483 rows in 51 files) — opaque UUIDs with no name, as credential_org. Against `oauthAccount` they could only say "this account or another one", which no view asks'
  ),
  'tools-used': ignored(
    'the running set of tool names a session has called, rewritten as it grows; the tool_use blocks the reader parses are the same fact, with the calls themselves'
  ),
  'isolation-latch': ignored(
    'a CLI latch re-appended with the session-metadata tail (beside atis-latch, mode, permission-mode); `side: "connectors"` in all 11 rows, nothing else in it'
  ),
  // These three generic names occur only in a Workflow run's resume journal,
  // `subagents/workflows/<runId>/journal.jsonl`, never in a session transcript.
  launched: ignored(
    'the first row of a Workflow resume journal: a bare `{type}` marking the run as launched'
  ),
  started: ignored(
    "a Workflow resume journal row: one agent() call started (cache key, agentId, label, phase). workflows-reader reads the same agentId, label, phase and state from the run's state JSON (`workflowProgress`)"
  ),
  // ── 2.1.336 → 2.1.339 ───────────────────────────────────────────────────
  'api-request-route': ignored(
    'which provider and credential an API request went through (`anthropic`/`login` on all 50 rows, in one file), written beside the api-request wire log; nothing a transcript view draws'
  ),
  'denial-counts': ignored(
    "the CLI's running count of denied tool calls (`consecutive`, `total`; 4 rows in 2 files) — the counter behind its denial backoff. The denied calls are in the transcript as their own tool results"
  ),

  result: ignored(
    "a Workflow resume journal row: an agent() call's cached result, keyed like `started`. The run-state JSON carries a preview of it, and the full text is the last turn of that agent's own transcript, which the drill-down shows"
  ),
};

/**
 * `attachment.type` of an `attachment` row — the context Claude Code injects
 * around a turn. Census axis: `attachmentType`.
 */
export const ATTACHMENT_TYPES = {
  // ── ignored ─────────────────────────────────────────────────────────────
  total_tokens_reminder: ignored(
    'the per-turn token budget line; noise at transcript scale (10k+ rows)'
  ),
  deferred_tools_delta: ignored(
    'which tool schemas were deferred this turn; an SDK transport detail'
  ),
  deferred_tools_record: ignored('as deferred_tools_delta'),
  agent_listing_delta: ignored(
    'the agent roster injected into the prompt; agents-reader reads the definitions themselves'
  ),
  mcp_instructions_delta: ignored(
    'MCP server instructions injected into the prompt; mcp-reader reads the config'
  ),
  skill_listing: ignored(
    'the skill roster injected into the prompt; skills-reader reads the definitions'
  ),
  auto_mode: ignored('which auto-mode flags were active; a harness detail'),
  date: ignored('the date line injected into the prompt'),
  date_change: ignored('as date'),
  language: ignored('the response-language line injected into the prompt'),
  model: ignored('the model identity line; the assistant rows carry `model` themselves'),
  advisor_tool: ignored('whether the advisor tool was offered this turn'),
  workflow_size_guideline_change: ignored('the workflow size guideline injected into the prompt'),
  instructions: ignored('which CLAUDE.md files were loaded; claude-md-reader reads them directly'),
  command_permissions: ignored('the allowlist a slash command ran under'),
  read_truncation_notice: ignored(
    'a banner saying a Read was truncated; the tool_result shows the truncation'
  ),
  bash_output_audience_note: ignored(
    "annotates a Bash call with who its output was shown to; the row carries nothing but that call's toolUseID"
  ),
  batching_reminder_sent: ignored(
    'a prompt-side nudge to batch tool calls, with the model it went to; harness coaching, not session content'
  ),
  silent_turn_reminder: ignored(
    'as batching_reminder_sent: a nudge to speak up when a turn goes quiet'
  ),
  output_style: ignored(
    'the active output style and the reminder it injects per turn — the class of `language` and `model`; prompt_snapshot is the general case if "what prompt did this turn run with" is ever wanted'
  ),
  output_style_instructions: ignored("as output_style, carrying the style's whole system prompt"),

  // ── candidate ───────────────────────────────────────────────────────────
  edited_text_file: candidate(
    'filename + snippet of a file the user edited mid-session — a real transcript event with nowhere to show'
  ),
  queued_command: candidate(
    "overlaps transcript-extras' queue-operation pass (#245); may be the better source, and carries commandMode/origin that the queue rows do not"
  ),
  nested_memory: candidate(
    'a nested CLAUDE.md pulled in mid-session; the CLAUDE.md view shows only the static cascade'
  ),
  task_reminder: candidate('the todo list as of a turn — the raw material for a task timeline'),
  environment: candidate(
    'the environment snapshot and its changes (cwd, platform, git branch) per session'
  ),
  session_context: candidate('the session context block and why it changed'),
  prompt_snapshot: candidate(
    'the system prompt and tool list a turn actually ran with — what a "why did it do that" view needs'
  ),
  plan_mode: candidate(
    'plan-mode entry with the plan file path; plans-reader finds plans on disk without the link to the session'
  ),
  plan_mode_exit: candidate('as plan_mode'),
  remote_session_change: candidate(
    'commit/PR/URL of a remote (cloud) session — the only record that a session ran elsewhere'
  ),
  opened_file_in_ide: candidate('IDE context: which file the user had open'),
  selected_lines_in_ide: candidate('IDE context: the lines the user had selected, with content'),

  // Hooks have no representation anywhere in the app, and a hook is not a
  // spectator: its stdout is injected into the turn, so a turn can act on
  // something the transcript never shows.
  hook_success: candidate(
    'a hook that ran: hookEvent, hookName, command, exitCode, durationMs, stdout/stderr. Nothing records that a hook fired'
  ),
  hook_additional_context: candidate(
    'what a hook injected into the turn — content the model read and the viewer does not show (the #245 class)'
  ),
  thinking_stripped: candidate(
    'thinking blocks were dropped from the turn (scope: "all"); what is left renders as if nothing was cut'
  ),

  // ── 2.1.278 → 2.1.283 ───────────────────────────────────────────────────
  credential_org: ignored(
    "the organization the session's credentials belong to, as an opaque UUID with no name — nothing a transcript view could show"
  ),
  thinking_drop: ignored(
    "diagnostics of one API request: how many earlier thinking blocks the client left out of what it sent (reason prefix_mismatch), with the request id, model and block hashes. The transcript's own thinking blocks are untouched, so the notes still draw; not written after 2.1.280 in the rows observed"
  ),
  advisor_stripped: unknown(
    'a bare `{type}`, always right after a `thinking_stripped` row in a session that consulted the advisor earlier. The consult rows stay in the file and still draw as markers, so nothing the view shows is lost. A row with a payload (a scope, which consults) would say whether it marks the consults leaving the model context — the question `thinking_stripped` already asks'
  ),
  inlined_image_paths: ignored(
    'follows a human turn with a pasted image: tells the model where the harness saved a copy (under ~/.claude/uploads/<session>/) and not to Read it just to look. The picture itself is the `image` block on that user row, already drawn'
  ),

  // ── 2.1.294 → 2.1.336 ───────────────────────────────────────────────────
  budget_usd: ignored(
    'the per-turn "USD budget: $used/$total" reminder of a session run with a spending cap (SDK sessions only, 75 rows) — the class of total_tokens_reminder. The running cost is cost-state, which is the candidate for that'
  ),
  structured_output: ignored(
    "the structured result of a session asked for one (a JSON schema), keyed by toolUseID: in all 20 rows identical to the input of the `StructuredOutput` tool_use just before it, which the view already draws. Its `data` is the caller's own schema and is not walked (FOREIGN_SCHEMA_MAPS)"
  ),
  // The next three are what a compaction puts back in front of the model:
  // every one of the rows on disk follows a compaction summary.
  file: ignored(
    'a file read before a compaction, re-read and re-injected after it (all 14 rows follow a compaction summary). The original Read is in the transcript above the marker. A `file` row that did not follow a compaction would be something else and deserve a second look'
  ),
  compact_file_reference: ignored(
    'as `file`, for a file too large to re-include: names it and tells the model to Read it again if needed'
  ),
  invoked_skills: ignored(
    'the skills invoked before a compaction, with their content, re-injected after it; the original Skill calls and their expansions are above the marker, where transcript-extras reads them (#246)'
  ),
  // ── 2.1.336 → 2.1.339 ───────────────────────────────────────────────────
  hook_non_blocking_error: candidate(
    'a hook that failed without stopping the turn: hookEvent, hookName, command, exitCode, stderr (8 rows, UserPromptSubmit and Stop). As hook_success, nothing in the app says a hook ran, so a broken one is invisible too'
  ),
  skill_mention: ignored(
    'the reminder that the user typed a skill name (`/<skill>`) and the model may call the Skill tool for it — prompt scaffolding. The user row shows the name, and the Skill call that follows is drawn'
  ),
};

/**
 * `type` of a block inside `message.content[]`.
 * Census axis: `contentBlock`. This is the axis that catches the #245/#246
 * class of bug: `parseContentArray` drops an unrecognised block with no
 * signal at all, so a block type that appears here and is not `read` is
 * content missing from the transcript view.
 */
export const CONTENT_BLOCKS = {
  text: read('session-reader/parseContentArray'),
  thinking: read('session-reader/parseContentArray'),
  tool_use: read('session-reader/parseContentArray'),
  tool_result: read('session-reader/parseContentArray'),

  // Was a candidate — "a pasted or screenshotted image in a user message —
  // dropped entirely, so the transcript shows a turn reacting to nothing" —
  // and has since been picked up: kept as an `image` block on the message,
  // and, inside a tool_result's content array, on the result's `images`.
  image: read('session-reader/parseContentArray'),
  server_tool_use: candidate(
    'a server-side tool call (web_search, …); dropped, so the turn shows no tool at all'
  ),
  // Was a candidate — "the advisor tool's answer; dropped like server_tool_use"
  // — and has since been picked up: the reader folds it together with its
  // `server_tool_use` into one `advisor` block, so the type that comes out is
  // not the type that went in.
  advisor_tool_result: read('session-reader/parseContentArray → advisor'),
  redacted_thinking: candidate(
    'encrypted thinking the API returns in place of a thinking block; not yet seen on disk but the API emits it'
  ),
};

/**
 * `subtype` of a `system` row. Census axis: `systemSubtype`.
 * The parent `system` row is itself a candidate; these say what would be in it.
 */
export const SYSTEM_SUBTYPES = {
  turn_duration: candidate('wall-clock duration of a turn'),
  stop_hook_summary: candidate('what a Stop hook printed'),
  away_summary: candidate('the summary written when the user stepped away'),
  compact_boundary: read(
    'session-reader — the compaction marker that replaces the summary row under it'
  ),
  local_command: candidate(
    'output of a builtin slash command — the real output session-reader drops the "No response requested." placeholder for'
  ),
  informational: candidate('a CLI notice shown inline'),
  bridge_status: ignored('remote-bridge connection state'),
  model_refusal_fallback: candidate(
    'records that the model refused and the CLI fell back — worth surfacing, it explains an odd turn'
  ),
  model_refusal_no_fallback: candidate(
    'as model_refusal_fallback, with no fallback to fall back to — explains a turn that ends without an answer'
  ),
  api_error: candidate(
    'an API call that failed and is being retried: the error (a `formatted` line such as "Connection lost while your computer was asleep"), attempt n of maxRetries, the wait. All 7 rows are a first retry after the machine slept; a turn that stalls on retries shows as a silent gap. A failure that outlasts the retries is the assistant row with isApiErrorMessage'
  ),
};

/**
 * Fields of a chat row that carry something, keyed by the dotted key-path the
 * census reports. Census axis: `field` — but a *partial* one, and the only
 * table that is allowed to be incomplete.
 *
 * Enumerating every field of every row by hand would be a second copy of the
 * format, wrong within a week, so the key-path axis is otherwise baseline-only:
 * a field with no entry here is reported once as new and then goes quiet. What
 * this table adds is a place to keep the ones worth keeping — a field we looked
 * at and decided about stays visible in the backlog instead of being absorbed
 * into the baseline and forgotten.
 *
 * Coverage: the census walks the fields of every row type in ROW_TYPES that is
 * not `ignored`, three levels deep. So a field added to a `read` or `candidate`
 * row is caught, and a field added to an `ignored` one is not — which is the
 * intended trade, since `ignored` says we decided the row carries nothing. If
 * you move a row out of `ignored`, its fields start being collected and the
 * next run reports all of them at once.
 */
export const FIELDS = {
  'assistant.message.usage.input_tokens': read('session-reader/parseUsage'),
  'assistant.message.usage.output_tokens': read('session-reader/parseUsage'),
  'assistant.message.usage.cache_read_input_tokens': read('session-reader/parseUsage'),
  'assistant.message.usage.cache_creation_input_tokens': read('session-reader/parseUsage'),
  'assistant.message.model': read('session-reader'),
  'assistant.uuid': read('session-reader'),
  'assistant.timestamp': read('session-reader'),
  'assistant.isSidechain': read('session-reader'),
  'user.isMeta': read('session-reader + transcript-extras'),
  'user.isCompactSummary': read('session-reader + transcript-tail'),
  'system.compactMetadata.preTokens': read('session-reader'),
  'system.compactMetadata.trigger': read('session-reader'),
  'user.parentUuid': read('transcript-extras'),
  'queue-operation.operation': read('transcript-extras'),
  'queue-operation.content': read('transcript-extras'),
  'queue-operation.timestamp': read('transcript-extras'),

  'assistant.isApiErrorMessage': candidate(
    'the turn failed against the API; the transcript renders it as ordinary assistant prose'
  ),
  'assistant.isAbortedMidStream': candidate(
    'the turn was interrupted mid-stream, so its content is a fragment — worth marking, the way "sent mid-turn" marks an absorbed message'
  ),
  'assistant.truncatedAfterOutput': candidate(
    'output was cut; the transcript shows the fragment as if complete'
  ),
  'assistant.apiErrorStatus': candidate('the HTTP status behind isApiErrorMessage'),
  'assistant.forkedFrom': candidate(
    'session + message this one forked from — the missing edge for a fork/branch view, alongside the continued-in row type'
  ),
  'assistant.supersedesUuids': candidate(
    'messages this row replaces after a rewind; the reader dedupes by uuid only, so a superseded message may still be shown'
  ),
  'assistant.attributionSkill': candidate(
    'which skill produced the turn — the direct signal transcript-extras reconstructs from the "Base directory for this skill" row (#246)'
  ),
  'assistant.attributionAgent': candidate('which subagent produced the turn'),
  'assistant.attributionPlugin': candidate('which plugin produced the turn'),
  'assistant.attributionMcpServer': candidate('which MCP server produced the turn'),
  'assistant.message.stop_reason': candidate(
    'why the turn ended (max_tokens, refusal, tool_use); explains a truncated-looking turn'
  ),
  'assistant.message.context_management': candidate(
    'what the API dropped from context — the compaction record the SDK read truncates at'
  ),
  'assistant.effort': candidate('the reasoning effort a turn ran at'),
  'assistant.slug': candidate("the CLI's short session slug"),
  // Was a candidate: "branch the turn ran on". Read on assistant rows only (a
  // user row's tail sits behind `toolUseResult`); the session list still has no
  // branch column.
  'assistant.gitBranch': read('session-reader + transcript-extras'),
  'assistant.version': candidate(
    'the Claude Code version that wrote the row — the field a drift report should group by'
  ),
  'queue-operation.reason': candidate(
    'absorbed_mid_turn / delivered_to_agent; transcript-extras deliberately ignores it (#245) but it is the only thing distinguishing the two'
  ),

  // Everything below arrived with Claude Code 2.1.266-2.1.269 — the first
  // upgrade the drift watch caught while it was still fresh. Two of them are
  // maps keyed by tool_use id, which is what forced the census to learn that a
  // key can be a generated id and still look like a field name.
  'assistant.wireToolInputs': ignored(
    "the input each tool call was sent BEFORE Claude Code normalized it, keyed by tool_use id. It differs from the `tool_use` block the app renders in 943 of 1,504 pairs, and both kinds of difference say the block is the normalized one: 934 are a Bash command whose leading `cd <project> &&` the CLI resolved into the call's cwd and dropped, and 81 are an `Edit` whose `replace_all: false` the block carries as a filled-in default and the wire does not. So the transcript already shows the better of the two, and what this adds is the literal model output — nothing a reader of the session is missing. What sits under the id is the invoked tool's own input schema, which the census records the existence of and deliberately does not descend into (FOREIGN_SCHEMA_MAPS)"
  ),
  'assistant.wireIngestContext': ignored(
    "a per-tool-call `{cwd}`, identical to the row's own cwd in all 831 observations — and the row cwd is what the app already reads. It would stop being a copy only if a dispatch ran somewhere else, which no row on disk shows"
  ),
  // Read, though every row on disk has it null: `rowEffort` takes it when it is
  // a non-empty string and falls back to `effort`, which is the whole point of
  // the guard — the field is the per-turn override, and the fallback is what a
  // `??` on a null would have got wrong.
  'assistant.perTurnEffort': read('transcript-extras/rowEffort'),
  // Read since #265: the diff of the files a Bash call edited. The file reader
  // has the whole row and stamps the `tool_result` block itself; the SDK path
  // never sees `toolUseResult` at all and recovers it in the second pass, keyed
  // by the row's only `tool_use_id`.
  'user.toolUseResult.bashEditDiff': read('session-reader + transcript-extras'),
  'user.toolUseResult.task': candidate(
    'a background task as of the turn — task_id, task_type ("local_bash"), status, description, output, exitCode — written by TaskCreate and TaskOutput. tasks-reader reads `~/.claude/tasks/`, so the app knows the tasks; nothing links one to the turn that spawned or polled it'
  ),
  'user.toolUseResult.retrieval_status': candidate(
    '"timeout" / "not_ready" on a TaskOutput poll: whether the turn actually got the output it asked for. The pair of `task` above, and the difference between a turn that read a result and one that gave up waiting'
  ),
  'user.toolUseResult.failed_mcp_servers': candidate(
    'name + errorCode + error of an MCP server that failed to connect for the session (one row so far, on a ToolSearch result). The mcp:* views list what is configured; nothing today records that a server was down while a session ran, which is the first thing a missing tool call looks like'
  ),
  // The `Artifact` tool's publish result — the page a session published on
  // claude.ai. Read since the chat and Mission Control started drawing it: the
  // prose of the result names the page too, but inside a kilobyte of
  // instructions written for the harness, so every one of these fields is what
  // the card shows instead of parsing that prose.
  'user.toolUseResult.artifact_id': read('transcript-extras + chat/artifact'),
  'user.toolUseResult.url': read('transcript-extras + chat/artifact'),
  'user.toolUseResult.title': read('transcript-extras + chat/artifact'),
  'user.toolUseResult.updated': read('transcript-extras + chat/artifact'),
  'user.toolUseResult.audience': read('transcript-extras + chat/artifact'),
  // Settled: `seq` is the version ordinal. On the 8 publish results in the
  // corpus that carry both it and the `(Version N)` of the prose the two agree
  // every time, and the lone `seq: 7` that this entry used to call unexplained
  // is the seventh version of a page whose six earlier publishes, in that same
  // session, carry neither `seq` nor a `(Version N)` of their own. Absent on
  // older transcripts, where no version is shown
  // rather than one counted from the publishes a session happens to hold.
  'user.toolUseResult.seq': read('transcript-extras + chat/artifact'),
  'user.toolUseResult.version': ignored(
    'the publish build id (`1789753451-a182`), not a number a reader could place: `seq` is the version a page is on, and printing both would put two different answers to "which version" side by side'
  ),
  'user.toolUseResult.contract': ignored(
    "the artifact runtime's version the page was stored against — a property of the platform, not of the page"
  ),
  'user.toolUseResult.liveSubscription': ignored(
    'whether the publishing session is watching the page for versions published elsewhere. It describes that session, is already stale by the time a transcript is read, and says nothing about the page'
  ),
  'attachment.attachment.managedCommit': unknown(
    'false in all 13 `remote_session_change` rows, as is its `managedPr` twin. A cloud session that actually produced a commit or a PR would say whether these mark one the managed environment created rather than one the user pushed — and so whether a remote-session view has to tell the two apart'
  ),
  'attachment.attachment.managedPr': unknown('as managedCommit: false in all 13 rows observed'),
  'attachment.renderedInHumanTurn': ignored(
    'what was injected into the human turn beside a queued command: in all 14 parts observed it is the background-task `<system-reminder>`, prompt scaffolding the CLI shows nobody. The command itself is the `queued_command` attachment, which carries its own verdict'
  ),

  // The `Agent` tool's result when the dispatch is a *named teammate* rather
  // than an anonymous sub-agent (`status: 'teammate_spawned'`). One row in the
  // corpus so far — the spawn that launched the drift check that first saw it —
  // but every team run writes this shape, so it is triaged now rather than
  // absorbed into the baseline.
  'user.toolUseResult.team_name': candidate(
    'the team a spawn belongs to; teams-reader only ever sees a team name inside a message tag, so nothing today links a dispatch to the team run it was part of'
  ),
  'user.toolUseResult.agent_id': candidate(
    'the addressable `<name>@<team>` teammate id, in the same form teams-reader parses out of message tags — the spawn row is where it is declared. Note it does NOT key the `subagents/agent-*.jsonl` sidecar, whose own key is a separate `<name>-<hex>` slug'
  ),
  'user.toolUseResult.teammate_id': candidate(
    'held the identical value to agent_id in the one row observed; kept separate until a row shows them diverge'
  ),

  'user.toolUseResult.agent_type': ignored(
    "duplicates the dispatch input's `subagent_type`, which is what the renderer already reads (MessageBubble.tsx, ToolGroupCard.tsx, session-tails.ts)"
  ),
  'user.toolUseResult.model': ignored(
    "teams-reader already reads `model` from the teammate's `agent-*.meta.json` sidecar, and the spawned agent's own rows carry `message.model` — this is the third copy"
  ),
  'user.toolUseResult.color': ignored(
    "teams-reader already reads `color` from the teammate's `agent-*.meta.json` sidecar; the chat view resolves its own agent colors from `subagent_type` (MessageBubble.tsx:532)"
  ),
  'user.toolUseResult.plan_mode_required': ignored(
    'spawn-time configuration of the agent definition, readable from the definition itself; the `permission-mode` row type is what records the mode a session actually ran in'
  ),
  'user.toolUseResult.is_splitpane': ignored(
    'terminal layout bookkeeping — where the teammate is displayed, not what it did'
  ),
  'user.toolUseResult.tmux_session_name': ignored(
    'terminal layout bookkeeping; `"in-process"` for an in-process teammate, a real tmux name only when one backs it'
  ),
  'agent-meta.agentType': candidate(
    'the sub-agent\'s readable type ("Explore", "general-purpose", …), present in all 35 sidecars on disk since 2026-08-22 and read by nothing. subagents-reader reconstructs the same fact indirectly and its header comment (lines 14-20) still claims it "is NOT in the subagent file" and must be matched by prompt prefix — which is doubly stale, since the code itself already joins on parent_tool_use_id (line 166). Reading this field would replace an inference with a fact; the comment needs correcting either way'
  ),
  'agent-meta.toolUseId': candidate(
    'the parent tool_use this sidecar belongs to — the same join subagents-reader makes from the transcript side, available here directly'
  ),
  'agent-meta.spawnDepth': candidate(
    'how deep a nested spawn is; would let a sub-agent tree be shown as a tree'
  ),
  'agent-meta.description': read('subagents-reader'),
  'agent-meta.isFork': read('subagents-reader'),
  'agent-meta.type': ignored(
    'synthetic — the census stamps the `agent-meta` row type onto these objects itself, since the files carry no type field of their own'
  ),

  // The rest appear only on a *teammate* spawn: 1-2 of the 35 sidecars on disk,
  // so the shape is thinly observed and these verdicts are provisional.
  'agent-meta.teamName': candidate(
    'the team a sub-agent run belonged to; the same gap as user.toolUseResult.team_name, from the sidecar side'
  ),
  'agent-meta.parentAgentId': candidate(
    'the spawning agent — with spawnDepth, the other half of a sub-agent tree'
  ),
  'agent-meta.taskKind': candidate(
    'what kind of dispatch this was; it is the field teams-reader gates on, so it decides whether the sidecar is read at all'
  ),
  'agent-meta.permissionMode': candidate(
    'the mode the sub-agent ran under — the per-agent counterpart of the permission-mode row'
  ),
  'agent-meta.model': ignored("the sub-agent's own transcript rows carry message.model"),
  'agent-meta.name': ignored(
    'the teammate name, also the addressable id in toolUseResult.agent_id'
  ),
  'agent-meta.color': ignored('CLI label colour; the app resolves its own from the agent type'),
  'agent-meta.planModeRequired': ignored(
    'spawn-time configuration, readable from the agent definition'
  ),
  'agent-meta.requestShape': ignored('SDK request bookkeeping'),
  'agent-meta.requestNonInteractive': ignored('SDK request bookkeeping'),

  'user.toolUseResult.tmux_window_name': ignored('as tmux_session_name'),
  'user.toolUseResult.tmux_pane_id': ignored('as tmux_session_name'),

  // ── who put a user row in the transcript ────────────────────────────────
  // `origin` says where a user row came from. Read since #274 by
  // transcript-extras (the inbound bubble: kind, body, from, verifiedPeerPid,
  // name) and since #280 by session-exchange too, which joins the receiver's
  // `msg_id`/`hopChain` with the sender's `toolUseResult.msg_id` across every
  // transcript on disk. The same object appears under
  // `attachment.attachment.origin.*` when the receiver was mid-turn and the
  // message was queued; both readers read both forms.
  'user.origin.kind': read('transcript-extras'),
  'user.origin.body': read('transcript-extras + session-exchange'),
  'user.origin.msg_id': read('transcript-extras + session-exchange'),
  'user.origin.from': read('transcript-extras'),
  'user.origin.verifiedPeerPid': read('transcript-extras + session-exchange'),
  'user.origin.name': read('transcript-extras + session-exchange'),
  'user.origin.hopChain': read('transcript-extras + session-exchange'),
  // The sender's half of a message between sessions (#280): the id the
  // receiver's `origin.msg_id` joins on, and the assistant row that made the
  // `SendMessage` call — the turn the exchange page opens on the sender's side.
  'user.toolUseResult.msg_id': read('session-exchange + transcript-extras'),
  // The same result, read for the outbound bubble: `routing` tells a
  // teammate's inbox from another session, `display` is the one line Claude
  // Code wrote to be shown.
  'user.toolUseResult.routing': read('transcript-extras'),
  'user.toolUseResult.display': read('transcript-extras'),
  'user.sourceToolAssistantUUID': read('session-exchange'),
  'user.origin.fromMode': unknown(
    '"prompting" in every row observed; a second value would say what it distinguishes'
  ),
  // Present only when the sender is an agent inside this session; its absence,
  // with `from: uds:…` and verifiedPeerPid, is what separates another session
  // from a sub-agent — both are written as kind "peer". `parseInbound` reads it
  // on both delivery forms, and session-exchange keeps an agent out of a thread.
  'attachment.attachment.origin.senderTaskId': read('transcript-extras + session-exchange'),
  'user.origin.senderTaskId': read('transcript-extras + session-exchange'),
  // A background agent's final report, handed back as a peer message since
  // Claude Code 2.1.276 — no name, no pid, no msg_id, and a harness frame
  // inside `body`. `parseInbound` strips the frame, and the name comes from the
  // dispatch that launched the agent: its result carries the same id as
  // `agentId`, and `description` is the line the Agents list shows (#297).
  'user.origin.handback': read('transcript-extras'),
  'attachment.attachment.origin.handback': read('transcript-extras'),
  'user.toolUseResult.agentId': read('transcript-extras (hand-back name)'),
  'user.toolUseResult.description': read('transcript-extras (hand-back name)'),
  'attachment.attachment.isMeta': candidate(
    'marks an attachment as harness-injected rather than typed; matters once attachment rows are read at all'
  ),

  'assistant.errorDetails': candidate(
    'the raw API error behind a failed turn (a 429 body, say); the pair of isApiErrorMessage and apiErrorStatus, which are candidates already'
  ),
  'system.commandRun': candidate(
    'which slash command ran, with its arguments — the part of the local_command row that says what happened'
  ),
  'user.mcpMeta.structuredContent': ignored(
    "the payload an MCP server returns: its keys are that server's schema, not Claude Code's format, so they enter the baseline as noise and mean nothing to a reader"
  ),
  'attachment.attachment.removed': ignored(
    'on an `instructions` attachment: a CLAUDE.md that left the cascade mid-session; claude-md-reader reads the files themselves'
  ),

  // ── 2.1.278 → 2.1.283 ───────────────────────────────────────────────────
  // A queued human message now says it is one: the attachment carries the
  // arrival time the queue-operation pairing has to reconstruct (#245, #275).
  'attachment.attachment.humanTurn': candidate(
    'true on a `queued_command` whose origin is the user typing mid-turn (origin.kind human, commandMode prompt): the discriminant that would let that attachment replace the queue-operation pairing transcript-extras does for #245'
  ),
  'attachment.attachment.from': candidate(
    'on a `thinking_stripped` with scope "partial": the message id and thinking block the stripping starts from — the anchor a "reasoning cut here" marker would need'
  ),
  'attachment.attachment.usage': ignored(
    "tokens, tool uses and duration of a background task, on the queued_command of its task-notification — the figures of the notification's own <usage>, which the card already reads"
  ),
  'attachment.attachment.toolChange': ignored(
    '"add" on an `advisor_tool` attachment when the reviewer became available; the consults are what the view draws'
  ),
  'attachment.attachment.paths': ignored(
    'on an `inlined_image_paths` attachment: the saved copies of the pasted images, which the user row already carries as `image` blocks'
  ),
  // Was a candidate: the page drew as a plain chip, because its result has url,
  // title and version but no artifact_id and the reader required both. The URL
  // now stands in for the id (one-to-one wherever both are written), and the
  // rail joins the creation to the publishes that follow on that URL.
  'user.toolUseResult.created_from_type': read('transcript-extras + chat/artifact'),
  'user.toolUseResult.discardedCommits': candidate(
    'ExitWorktree with discard: how many commits were thrown away with the worktree (a number) — with discardedFiles, the one record that work was discarded, which nothing shows'
  ),
  'user.toolUseResult.discardedFiles': candidate('as discardedCommits: the files discarded'),
  'user.toolUseResult.contentNotInModelContext': ignored(
    'true on an Edit result whose content was not sent back to the model; the diff the view draws comes from the input and the patch'
  ),
  'user.queueOrigin': candidate(
    'which Artifact watch raised a task-notification (source artifact-watch-lifecycle / artifact-auto-react, the page slug and display name, watchEnded): the card could name the page and say the watch ended instead of drawing a generic task notice'
  ),
  'user.queueTranscriptOnly': unknown(
    'true on a single task-notification row, which the view draws as any other card. Presumably a notification recorded without being queued to the model; a second specimen, or one on a human row, would say whether the view should mark it'
  ),
  'user.serverClassifierContext': ignored(
    'the auto-mode permission classifier: its request id and the context it was sent (git state, live cwd, platform). Harness plumbing, the verdict is not in it, and it carries local paths'
  ),
  'assistant.serverClassifierRequest': ignored(
    'the id of that classifier request, as user.serverClassifierContext'
  ),
  'assistant.message.input_transformations': unknown(
    'an empty array on every row observed; a non-empty one would say what it records about the input'
  ),
  'agent-meta.worktreeCleanlyRemoved': ignored(
    "whether an isolated agent's worktree was torn down cleanly — sidecar bookkeeping"
  ),
  'user.turnOrigin': ignored(
    "the row's origin kind again (peer, task_notification, …); transcript-extras reads origin.kind"
  ),
  // ── Claude Code 2.1.292 ────────────────────────────────────────────────
  'assistant.message.stop_details.type': candidate(
    'why the turn stopped, beside assistant.message.stop_reason'
  ),
  'assistant.message.stop_details.category': candidate('as stop_details.type'),
  'assistant.message.stop_details.explanation': candidate('as stop_details.type'),
  'assistant.message.stop_details.fallback_has_prefill_claim': candidate('as stop_details.type'),
  'assistant.message.usage.fallback_credit': unknown(
    'null on every row observed; a non-null one would say whether cost-tracker should subtract it from a fallback turn'
  ),
  'assistant.thinkingDurationMs': candidate(
    'how long the turn thought; a thinking block shows no duration'
  ),
  'attachment.attachment.builtInTypes': ignored(
    'attachment bookkeeping; attachments are not read (see ATTACHMENT_TYPES)'
  ),
  'attachment.attachment.surfacedDefinitions': ignored('as attachment.attachment.builtInTypes'),
  'attachment.attachment.delivery_id': ignored('an id; nothing joins on it'),
  'attachment.attachment.reminderId': ignored('an id; nothing joins on it'),
  'attachment.attachment.runId': ignored('an id; nothing joins on it'),
  'attachment.attachment.origin.producer': ignored('which harness component wrote the row'),
  'attachment.renderedBesideToolResult': ignored('how the CLI placed the attachment on screen'),
  'attachment.renderedRole': ignored('as attachment.renderedBesideToolResult'),
  'queue-operation.commandUuid': ignored('an id; nothing joins on it'),
  'queue-operation.deliveryId': ignored('an id; nothing joins on it'),
  'user.origin.producer': ignored('which harness component wrote the row'),
  'user.origin.runId': ignored('an id; nothing joins on it'),
  'user.classifierBoundary': unknown(
    'true on a handful of rows; what boundary it marks is not clear from the rows'
  ),
  'user.toolEndsTurn': unknown(
    'true on a handful of rows; presumably a tool whose result ends the turn, not confirmed'
  ),
  'user.permissionDecision': candidate(
    "how a tool call was approved ({decision, source, reasonType}: accepted by config through a classifier, in the rows seen) — the permission dialog shows only the SDK chat's own asks, so a call the CLI auto-approved says nothing about why"
  ),
  'user.permissionDecision.decision': candidate('as user.permissionDecision'),
  'user.permissionDecision.source': candidate('as user.permissionDecision'),
  'user.permissionDecision.reasonType': candidate('as user.permissionDecision'),
  'user.turnPosition': candidate(
    'the 1-based prompt and turn index of a row within its session — what a turn navigator would number by'
  ),
  'user.turnPosition.promptIndex': candidate('as user.turnPosition'),
  'user.turnPosition.turnIndex': candidate('as user.turnPosition'),
  'user.usageLimitNote': candidate(
    'a short code ("wrap_up", "release") saying a usage limit shaped the turn'
  ),
  'worktree-state.worktreeSession.enteredExisting': ignored(
    'whether the session entered a worktree that already existed — bookkeeping'
  ),
  // The `Artifact` tool's own answers (listing types, design systems, files, a pin):
  // prose written for the harness, never drawn — `artifact-card` reads the publish only.
  'user.toolUseResult.artifact_types': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.design_system': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.design_system.unavailable': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.design_systems': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.design_systems.instances': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.design_systems.scope': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.design_systems.type': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.design_systems.type_url': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.file_list': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.file_list.cowritten': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.file_list.files': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.file_list.foreign': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.file_list.from_type': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.file_list.stored': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.file_list.type': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.file_list.url': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.file_list.ver': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.file_read.title': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.files_read.title': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.pin': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.pin.id': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.pin.name': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.pin.ref': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.quickstart.design_guidance': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.quickstart.types': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.read.title': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.type_instances': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.type_instances.instances': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.type_instances.scope': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.type_instances.type': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.type_instances.type_url': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.capabilities.sample': ignored(
    'an `Artifact` listing or read answer, written for the harness'
  ),
  'user.toolUseResult.bashEditDiff.shared': unknown(
    'a flag on the Bash edit diff; what it marks is not clear from the rows — bash-edit-diff-view does not read it'
  ),

  // ── 2.1.294 → 2.1.336 ───────────────────────────────────────────────────
  // A failed turn now says how it failed. The row is a `<synthetic>` assistant
  // row whose text ("API Error: …", "You've hit your 5-hour limit · resets …")
  // the view draws as ordinary prose — visible, but not marked as an error.
  'assistant.apiError': candidate(
    'the kind of failure behind isApiErrorMessage — usage_limit_reached, connection_failed, computer_slept in the 21 rows seen: the key an error marker would switch on, where today the row draws as an assistant reply'
  ),
  'assistant.apiErrorParams': candidate(
    'the detail of a usage-limit failure: `rate_limit_info` with the limit hit (five_hour, seven_day), when it resets (epoch seconds) and the overage state'
  ),
  'assistant.apiErrorParams.rate_limit_info': candidate('as assistant.apiErrorParams'),
  'assistant.apiErrorParams.rate_limit_info.status': candidate('as assistant.apiErrorParams'),
  'assistant.apiErrorParams.rate_limit_info.rateLimitType': candidate(
    'as assistant.apiErrorParams'
  ),
  'assistant.apiErrorParams.rate_limit_info.resetsAt': candidate('as assistant.apiErrorParams'),
  'assistant.apiErrorParams.rate_limit_info.overageStatus': candidate(
    'as assistant.apiErrorParams'
  ),
  'assistant.apiErrorParams.rate_limit_info.overageDisabledReason': candidate(
    'as assistant.apiErrorParams'
  ),
  'assistant.apiErrorParams.rate_limit_info.isUsingOverage': candidate(
    'as assistant.apiErrorParams'
  ),
  'assistant.streamCutCause': candidate(
    'why a stream was cut (stream_suspended, stale_connection) — the pair of truncatedAfterOutput, on the same rows'
  ),
  'assistant.failedResponseHadNoToolCall': ignored(
    'true on 11 failed responses: retry bookkeeping. The failure itself is apiError'
  ),
  // A safety classifier stopping a reply writes three things: a harness note to
  // the model (an isMeta user row, dropped), a `<synthetic>` "API Error: …
  // safeguards flagged this session" row, drawn as prose, and an error
  // tool_result "Not run: … stopped by a safety classifier" for every call the
  // stopped reply made. So the user sees that it happened; what nothing marks
  // is the stopped reply itself, which draws as an ordinary turn.
  'assistant.refusedMessageId': candidate(
    'the message id of the reply a safety classifier stopped, on the synthetic API-error row that follows it (8 rows, 4 files): with it the view could mark that reply as withheld instead of drawing it as a whole turn'
  ),
  'assistant.refusingModel': candidate('as assistant.refusedMessageId: the model that was stopped'),
  'assistant.toolInputStreamMs': candidate(
    'as thinkingDurationMs: how long a tool call took to stream its input — 267 calls over ten seconds, the longest almost two minutes, a gap that draws as nothing'
  ),
  'assistant.requestRef': ignored(
    'the id of the api-request row the turn came from; api-request is ignored'
  ),
  'assistant.requestedModel': ignored(
    "the model the request asked for: equal to message.model on all 18,578 rows that carry both. A row where they differed would be a fallback, which model_refusal_fallback records; the row's own model is what the view reads"
  ),
  'assistant.promptCacheRequested': ignored(
    'the prompt-cache TTL the request asked for (5m, 1h). cost-tracker prices the cache writes the usage reports, which is what was billed'
  ),
  'assistant.thinkingDisplay': ignored(
    '"updates" on every row: how the request asked for thinking to be returned, a request parameter'
  ),
  'assistant.madeBy': unknown(
    '"model" on all 3,891 rows, the synthetic API-error rows included; a second value would say what else it attributes a row to'
  ),
  'assistant.staysIfReplyIsCut': unknown(
    'true on 2 rows of one session, both real model turns (a thinking row, then tool_use). What it keeps if a reply is cut is not clear from them; a cut reply carrying it would settle it'
  ),
  'assistant.message.stop_details.cyber_verification': unknown(
    '`{type: "inactive"}` on 13 rows of a single session; an active one would say whether it explains a stopped turn, the question the other stop_details.* candidates ask'
  ),

  // The compaction marker reads preTokens and trigger; the rest is new.
  'system.compactMetadata': read('session-reader'),
  'system.compactMetadata.postTokens': candidate(
    'the context size right after a compaction; the marker says "was ~N tokens" and could say what it became'
  ),
  'system.compactMetadata.cumulativeDroppedTokens': candidate(
    'tokens dropped by every compaction of the session so far; as postTokens'
  ),
  'system.compactMetadata.durationMs': candidate(
    'how long the compaction took (75 to 132 s in the 3 rows); the marker shows no duration'
  ),
  'system.compactMetadata.preservedMessages': candidate(
    'the rows a compaction kept verbatim (uuids, an anchor); the marker implies everything above it was summarized'
  ),
  'system.compactMetadata.preservedMessages.uuids': candidate('as preservedMessages'),
  'system.compactMetadata.preservedMessages.allUuids': candidate('as preservedMessages'),
  'system.compactMetadata.preservedMessages.anchorUuid': candidate('as preservedMessages'),
  'system.compactMetadata.preservedSegment': candidate(
    'as preservedMessages, as a range: head, anchor and tail uuid'
  ),
  'system.compactMetadata.preservedSegment.headUuid': candidate('as preservedSegment'),
  'system.compactMetadata.preservedSegment.anchorUuid': candidate('as preservedSegment'),
  'system.compactMetadata.preservedSegment.tailUuid': candidate('as preservedSegment'),
  'system.compactMetadata.preCompactDiscoveredTools': ignored(
    'deferred tools loaded before the compaction, so the CLI can load them again after it'
  ),
  'system.compactMetadata.preCompactOrganizations': ignored(
    'organization UUIDs, as credential_org: opaque, with no name'
  ),
  'system.compactMetadata.preCompactOrganizationsCoverStart': ignored('as preCompactOrganizations'),
  'system.logicalParentUuid': ignored(
    'on a compact_boundary: the row it follows in the conversation, written because its own parentUuid is null. The rows before a compaction come back from the file (withRowsTheSdkChainMissed), not through this link'
  ),

  // `system.subtype: api_error` — a retried API call.
  'system.error': candidate('as system.subtype api_error: the error being retried'),
  'system.error.message': candidate('as system.error'),
  'system.error.formatted': candidate(
    'as system.error: the one line the CLI shows, e.g. "Connection lost while your computer was asleep"'
  ),
  'system.error.connection': candidate('as system.error: code, message, isSSLError'),
  'system.error.connection.code': candidate('as system.error.connection'),
  'system.error.connection.message': candidate('as system.error.connection'),
  'system.error.connection.isSSLError': candidate('as system.error.connection'),
  'system.error.isNetworkDown': candidate('as system.error'),
  'system.error.noResponse': candidate('as system.error; null on every row observed'),
  'system.error.rateLimits': candidate('as system.error; null on every row observed'),
  'system.retryAttempt': candidate('as system.subtype api_error: which attempt this was'),
  'system.maxRetries': candidate('as system.retryAttempt'),
  'system.retryInMs': candidate('as system.retryAttempt: how long until the next one'),
  'system.source': candidate('as system.subtype api_error: "connection_retry" on all 7 rows'),
  'system.failedHookErrorIndexes': candidate(
    'as stop_hook_summary: which of its hooks failed. An empty array on all 111 rows observed'
  ),
  'system.pendingWorkflowCount': candidate(
    'as turn_duration: Workflow runs still going when the turn ended (1 row) — why a turn can end with work in flight'
  ),

  // A background agent's hand-back now carries its report and its dispatch
  // directly. transcript-extras recovers both today: the report by stripping
  // the harness frame from `origin.body` (handbackReport), the name through the
  // dispatch result's agentId.
  'user.origin.handbackReportText': candidate(
    'the hand-back report without its harness frame (20 rows since 2.1.299) — what handbackReport() reconstructs by parsing prose; reading it would replace that parse'
  ),
  'attachment.attachment.origin.handbackReportText': candidate(
    'as user.origin.handbackReportText, on the queued form'
  ),
  'user.origin.handbackToolUseId': candidate(
    'the Agent tool_use that launched the agent handing back (4 rows since 2.1.331): a direct join for the hand-back name, which transcript-extras now resolves through the dispatch result'
  ),
  'user.refusedMessageId': candidate(
    'as assistant.refusedMessageId, on the harness note that tells the model its reply was stopped'
  ),
  'user.permissionDecision.reasonCode': candidate('as user.permissionDecision'),
  'user.permissionDecision.ruleSource': candidate('as user.permissionDecision'),
  'user.permissionDecision.grantScope': candidate('as user.permissionDecision'),
  'user.permissionDecision.classifierCategory': candidate('as user.permissionDecision'),
  'user.isVisibleInTranscriptOnly': ignored(
    'true on the compaction summary rows and only there (all 3), beside isCompactSummary, which session-reader reads'
  ),
  'user.mcpCallNotReadOnly': ignored(
    '"no_hint" on every MCP tool result: the server declared no read-only hint, which the permission check uses'
  ),
  'user.queueSkipSlashCommands': ignored('queue bookkeeping on a queued delivery'),
  'user.rowSource': ignored('which harness component wrote the row, as origin.producer'),
  'attachment.attachment.rowSource': ignored('as user.rowSource'),
  'user.sentAtMs': ignored(
    "the send time in epoch ms, within a second of the row's own timestamp on all 7 rows"
  ),
  'user.turnAttributionKey': ignored('an id; nothing joins on it'),
  'user.turnPromptId': ignored(
    'an id grouping the rows of one prompt; user.turnPosition is the numbering a turn navigator would use'
  ),
  'user.clientPlatform': unknown(
    '"desktop_app" on 3 human rows, all 2.1.335: probably the client a turn was typed in. Beside `entrypoint` it would matter only with a second value, a turn typed from another device'
  ),
  'user.isVirtual': unknown(
    'true on a single row, the harness note after a classifier stop (isMeta). A second specimen, or one on a row the view draws, would say what "virtual" means for a reader'
  ),
  'user.joinedNoticeLengths': unknown(
    'on one task-notification row that joined several notices into one; a second specimen would say whether the joined notices need drawing apart'
  ),
  'user.joinedNoticeOwn': unknown('as user.joinedNoticeLengths'),
  'user.joinedNoticeRunIds': unknown('as user.joinedNoticeLengths'),
  'user.sandboxed': unknown(
    'false on all 2,866 tool results; a true one (a sandboxed Bash) would say whether a tool card should mark it'
  ),
  'user.toolResultScreened': unknown(
    'true on 2 Write results and false on 201, all 2.1.334-2.1.335; the results read as ordinary. A screened result whose content changed would say what screening does'
  ),
  'user.toolUseResult.bashEditDiff.screened': unknown(
    'as user.toolResultScreened, on the Bash edit diff'
  ),
  'user.toolUseResult.bashEditDiff.createdFiles': ignored(
    'the paths a Bash call created — the same files `files[]` flags `created: true`, which parseBashEditDiff reads'
  ),
  'user.toolUseResult.bashEditDiff.deletedFiles': ignored('as createdFiles, for `deleted: true`'),
  'user.toolUseResult[].source': ignored(
    "an MCP tool's result kept as its raw content blocks (a browser screenshot); the image is also in the tool_result block, which parseContentArray reads"
  ),

  // Tool results that link to something the app already lists.
  'user.toolUseResult.runId': candidate(
    "the Workflow tool's launch result names its run: the join from the call in the transcript to the run workflows-reader lists, which today nothing draws"
  ),
  'user.toolUseResult.workflowName': candidate('as user.toolUseResult.runId'),
  'user.toolUseResult.summary': candidate(
    "as user.toolUseResult.runId: the run's one-line summary"
  ),
  'user.toolUseResult.scriptPath': ignored(
    "the Workflow run's script; workflows-reader finds it from the run-state JSON"
  ),
  'user.toolUseResult.transcriptDir': ignored(
    "where the Workflow run's agent transcripts live; workflows-reader derives it from the run id"
  ),
  'user.toolUseResult.taskType': ignored(
    '"local_workflow" on the Workflow launch result; the run id says the same'
  ),
  'user.toolUseResult.resumedAgentId': candidate(
    'the sub-agent a SendMessage woke back up: the join from the outbound bubble to the transcript it continued. Same value as revivedAgentId in both rows'
  ),
  'user.toolUseResult.revivedAgentId': candidate('as user.toolUseResult.resumedAgentId'),
  'user.toolUseResult.warnings': candidate(
    "an Artifact publish's warnings — e.g. that it replaced a version saved from the page a minute earlier; the artifact card shows the publish as clean"
  ),
  'user.toolUseResult.canContinueAgent': ignored(
    'true on Agent results: a hint to the model that the agent can be resumed with SendMessage'
  ),
  'user.toolUseResult.subagentCapApplied': ignored(
    "true on a sub-agent's Bash that hit the sub-agent timeout and moved to the background; timedOutAfterMs and backgroundTaskId on the same result say it"
  ),
  'user.toolUseResult.backgroundOutputPath': ignored(
    'the temp file a backgrounded Bash writes to, under the system temp dir: gone once the session ends'
  ),
  'user.toolUseResult.authUrl': ignored(
    "the one-time OAuth link an MCP server's authenticate tool returned; the result text carries it too"
  ),
  'user.toolUseResult.originalCwdMissing': ignored(
    'ExitWorktree bookkeeping; worktree-state records the worktree'
  ),
  'user.toolUseResult.restoredCwd': ignored('as originalCwdMissing'),
  'user.toolUseResult.rendered_locally': ignored('SendUserFile bookkeeping'),
  'user.toolUseResult.sections': ignored('a ListAgents answer, written for the harness'),
  'user.toolUseResult.notes': ignored('as sections'),
  'user.toolUseResult.notifications': ignored(
    'a ReadNotifications answer: relayed text, written for the harness'
  ),
  'user.toolUseResult.read_at': ignored('as notifications'),
  'user.toolUseResult.remaining': ignored('as notifications'),
  'user.toolUseResult.owned': ignored('an `Artifact` answer, written for the harness'),
  'user.toolUseResult.editsApplied': ignored('as owned'),
  'user.toolUseResult.new_files': ignored('as owned'),
  'user.toolUseResult.served_at': ignored('as owned'),
  'user.toolUseResult.served_root': ignored('as owned'),
  'user.toolUseResult.scope': ignored('as owned'),
  'user.toolUseResult.total': ignored('as owned'),
  'user.toolUseResult.read_of_type_link': ignored('as owned'),
  'user.toolUseResult.capabilities.paste': ignored('as owned'),
  'user.toolUseResult.quickstart.dashboard_type': ignored('as owned'),
  'user.toolUseResult.quickstart.motion_type': ignored('as owned'),
  'user.toolUseResult.quickstart.whiteboard_type': ignored('as owned'),
  'user.toolUseResult.artifact_type': ignored('as owned'),
  'user.toolUseResult.artifact_type.capabilities': ignored('as owned'),
  'user.toolUseResult.artifact_type.creatable': ignored('as owned'),
  'user.toolUseResult.artifact_type.description': ignored('as owned'),
  'user.toolUseResult.artifact_type.files': ignored('as owned'),
  'user.toolUseResult.artifact_type.instructions_file': ignored('as owned'),
  'user.toolUseResult.artifact_type.release': ignored('as owned'),
  'user.toolUseResult.artifact_type.tier': ignored('as owned'),
  'user.toolUseResult.artifact_type.title': ignored('as owned'),
  'user.toolUseResult.artifact_type.type_url': ignored('as owned'),
  'user.toolUseResult.type_file': ignored('as owned'),
  'user.toolUseResult.type_file.chars': ignored('as owned'),
  'user.toolUseResult.type_file.content': ignored('as owned'),
  'user.toolUseResult.type_file.path': ignored('as owned'),
  'user.toolUseResult.asset_uploads': ignored('as owned'),
  'user.toolUseResult.asset_uploads.results': ignored('as owned'),
  'user.toolUseResult.asset_uploads.url': ignored('as owned'),
  'user.toolUseResult.written': ignored(
    'an `ArtifactData` write answer; the call input says what was written'
  ),
  'user.toolUseResult.written.url': ignored('as written'),
  'user.toolUseResult.db_write': ignored('as written'),
  'user.toolUseResult.db_write.op': ignored('as written'),
  'user.toolUseResult.db_write.collection': ignored('as written'),
  'user.toolUseResult.db_write.doc_id': ignored('as written'),
  'user.toolUseResult.db_write.committed': ignored('as written'),
  'user.toolUseResult.db_write.version': ignored('as written'),
  'user.toolUseResult.db_write.results': ignored('as written'),
  'user.toolUseResult.db_write.usage': ignored('as written'),

  // Attachments: fields of subtypes that are already decided.
  'attachment.attachment.data': ignored(
    "on structured_output: the caller's own schema, not walked (FOREIGN_SCHEMA_MAPS)"
  ),
  'user.mcpMeta._meta': ignored(
    "an MCP server's own result metadata; its keys are that server's, as structuredContent, and are not walked"
  ),
  'attachment.attachment.needsAuthRedials': candidate(
    'MCP servers waiting to re-authenticate, on deferred_tools_delta — the same gap as user.toolUseResult.failed_mcp_servers: nothing records that a server was unavailable while a session ran'
  ),
  'attachment.attachment.addedServerInstructions': ignored(
    'on mcp_instructions_delta, which is ignored'
  ),
  'attachment.attachment.loadedNames': ignored('on deferred_tools_delta, which is ignored'),
  'attachment.attachment.removedByBlock': ignored('on deferred_tools_delta, which is ignored'),
  'attachment.attachment.tellsReplacedAreGone': ignored(
    'on deferred_tools_delta, which is ignored'
  ),
  'attachment.attachment.causeNeutral': ignored('on deferred_tools_delta, which is ignored'),
  'attachment.attachment.builtInPluginTypes': ignored('as attachment.attachment.builtInTypes'),
  'attachment.attachment.digests': ignored(
    'on skill_listing, which is ignored: hashes of the listed skills'
  ),
  'attachment.attachment.finishExposedWork': ignored('on auto_mode, which is ignored'),
  'attachment.attachment.used': ignored('on budget_usd, which is ignored'),
  'attachment.attachment.total': ignored('on budget_usd, which is ignored'),
  'attachment.attachment.remaining': ignored('on budget_usd, which is ignored'),
  'attachment.attachment.skillName': ignored('on skill_mention, which is ignored'),
  'attachment.attachment.skills': ignored('on invoked_skills, which is ignored'),
  'attachment.attachment.content.file': ignored('on a `file` attachment, which is ignored'),
  'attachment.attachment.savedCopyFraming': ignored('on a `file` attachment, which is ignored'),
  'attachment.attachment.savedCopyFraming.enveloped': ignored('as savedCopyFraming'),
  'attachment.attachment.toolsUsedDelta': ignored(
    'on queued_command: tool names first used since the last notice; the tool_use blocks carry them'
  ),
  'attachment.attachment.rereadEntry': ignored(
    'on edited_text_file: time, content hash and length of the file as last read — the bookkeeping behind the edit notice, not the edit'
  ),
  'attachment.attachment.rereadEntry.timestamp': ignored('as rereadEntry'),
  'attachment.attachment.rereadEntry.contentHash': ignored('as rereadEntry'),
  'attachment.attachment.rereadEntry.contentLength': ignored('as rereadEntry'),
  'attachment.attachment.rereadEntry.isPartialView': ignored('as rereadEntry'),
  'attachment.attachment.leadingTools': candidate(
    'as prompt_snapshot: the tool names its list starts with'
  ),
  'attachment.attachment.cutAtBoundary': unknown(
    'true on 10 prompt_snapshot rows; which boundary the snapshot was cut at is not clear from them, and a snapshot view would need to know'
  ),

  // Sub-agent sidecars.
  'agent-meta.finished': unknown(
    'true on 25 of the 94 sidecars and never false. If it is written when a run ends, a sub-agent list could tell a finished run from a live one without waiting for its notification; a sidecar seen during a run and again after it would settle it'
  ),
  'agent-meta.effort': ignored("the sub-agent's own transcript rows carry their effort"),
  'agent-meta.pickedEffortModel': ignored(
    "the model the effort choice was made for; the sub-agent's rows carry the model it ran on"
  ),
  'agent-meta.modelNotNamed': ignored(
    "spawn-time configuration: the dispatch named no model; the sub-agent's rows carry the model it ran on"
  ),
  'agent-meta.launchedWithDefaults': ignored('spawn-time configuration, as planModeRequired'),
  'agent-meta.isBuiltIn': ignored('whether the agent type is a built-in one; agentType names it'),
  'agent-meta.workflowPhase': ignored(
    "the Workflow phase a sub-agent ran in; workflows-reader reads it from the run's state JSON (phaseTitle)"
  ),

  'cost-state.modelUsage.{*}.{*}': candidate(
    'as cost-state: the per-model running totals now split cache writes by TTL (cacheCreationEphemeral5mInputTokens and its 1h twin). Collapsed because OPAQUE_KEY takes a 16-character key mixing digits and capitals for an id — precision lost, nothing leaked'
  ),
  // ── 2.1.336 → 2.1.339 ───────────────────────────────────────────────────
  'user.toolUseResult.totalTokens': candidate(
    "an Agent call's own summary: tokens, duration, tool count, per-kind tool stats (reads, edits, lines added/removed) and the usage breakdown. The Agent card could show what a sub-agent cost and did without opening its transcript"
  ),
  'user.toolUseResult.totalDurationMs': candidate('as user.toolUseResult.totalTokens'),
  'user.toolUseResult.totalToolUseCount': candidate('as user.toolUseResult.totalTokens'),
  'user.toolUseResult.toolStats': candidate('as user.toolUseResult.totalTokens'),
  'user.toolUseResult.usage': candidate('as user.toolUseResult.totalTokens'),
  'user.toolUseResult.agentType': ignored(
    "the sub-agent type of an Agent call, which the call's own input already names (`subagent_type`)"
  ),
  'user.toolUseResult.harnessNoteCount': ignored(
    'harness bookkeeping on an Agent result (note and tail counts, a section hash, the tools-used list, a saved-files note, advisor notes): how the result was assembled, not what it says'
  ),
  'user.toolUseResult.findings': ignored(
    'the ReportFindings result echoes its call (findings, level, count); the input the tool detail already shows holds the same findings'
  ),
  'user.toolUseResult.hiddenRunFailure': unknown(
    '"tests" on 5 Bash results and nothing else seen; reads like the harness flagging a failed test run behind a zero exit code. A row where it is set beside the command output, and one where it differs from "tests", would settle whether the tool card should show it'
  ),
  'user.toolResultRemedy': candidate(
    'after a refused tool call, the fix the CLI offers ({kind: "allow_rule", tool}; 3 rows). Beside user.permissionDecision it would say why a call did not run and how to let it'
  ),
  'user.toolLimits': ignored(
    'the tool list a restricted agent ran with, repeated on its user, assistant and attachment rows (["WebFetch"] on all 45 rows: the web-fetch sub-agent); the agent\'s definition says the same'
  ),
  'user.resultEndsInWaitingNote': ignored(
    'a harness flag that a tool result ends with a note to wait for a background task (true on 2 rows); the note itself is in the result text'
  ),
  'user.brief': unknown(
    '"asked" on 2 user rows and nothing else; what it marks is not clear. A row with another value, or one next to a known brief-mode turn, would settle it'
  ),
  'user.toolUseResult.handback': ignored(
    "an Agent result's mark that the sub-agent handed its report back (`send`), with the report and its tool-use id; the hand-back itself arrives as an origin row, which transcript-extras reads"
  ),
  'attachment.attachment.origin.handbackToolUseId': ignored(
    'ties a hand-back to the Agent call it answers; transcript-extras already pairs them by the task id (senderTaskId)'
  ),

  'file-history-snapshot.snapshot.hasUntrackedChanges': unknown(
    'true on 7 snapshots and never false. Whether "untracked" means changes the snapshot holds no backup for (a Bash edit, say) or changes outside git is not clear; a snapshot taken right after a known Bash edit would settle it'
  ),
};

/** The census axes, in report order. Each names its table and a label. */
export const AXES = [
  { key: 'rowType', label: 'row type', table: ROW_TYPES },
  { key: 'attachmentType', label: 'attachment.type', table: ATTACHMENT_TYPES },
  { key: 'contentBlock', label: 'message.content[].type', table: CONTENT_BLOCKS },
  { key: 'systemSubtype', label: 'system.subtype', table: SYSTEM_SUBTYPES },
];

/** The key-path axis. Partial by design (see FIELDS), so it is kept out of
 *  `AXES`: the census diffs it against the baseline, not against a table, and
 *  consults `FIELDS` only to decide what belongs in the backlog. */
export const FIELD_AXIS = { key: 'field', label: 'field', table: FIELDS };

/** The verdict recorded for `value` on `axis`, or `undefined` when it is drift. */
export function verdictFor(axisKey, value) {
  const axis = AXES.find(a => a.key === axisKey);
  return axis?.table[value];
}
