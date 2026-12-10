// IPC: the SDK chat (`sessions:` channels that drive a live ChatSession).

import { ipcMain } from 'electron';
import { randomUUID } from 'crypto';

import {
  ChatSession,
  ChatSessionParams,
  CanUseTool,
  PermissionResult,
} from '../modules/chat-runner';
import type { PermissionDecision } from '../shared/chat-types';
import { toPermissionRequest, toPermissionResult } from '../modules/chat-permissions';
import { parseSideQuestionRequest } from '../modules/side-question';
import { isValidSessionId } from '../utils';
import { emitChatNotification } from '../app-window';
import { claudeEnv, err, handleIpc, ok } from './kit';

// ─── Chat composer (Agent SDK with in-app approvals) ──────────────────────────
// Runs chat turns through the official Agent SDK (`modules/chat-runner.ts`) rather
// than spawning `claude -p`. The SDK persists to the same
// `~/.claude/projects/<hash>/<id>.jsonl` the terminal reads, so a message sent
// from ClaudeLens stays interchangeable with one typed via `claude --resume <id>`.
// Crucially the SDK exposes `canUseTool`: when Claude wants a non-auto-approved
// tool the callback fires here, we forward it to the renderer
// (`sessions:permissionRequest`), the user picks Allow / Always / Deny, and the
// decision (`sessions:permissionResponse`) flows back to the SDK — the interactive
// terminal experience, inside the app. Assistant text still streams live over
// `sessions:chatChunk`; on `chatDone` the watcher refetch renders the full turn.
//
// Streaming input mode: one long-lived ChatSession per chat view drives a single
// persistent `query()`. A send pushes into the live session (its context stays
// warm) instead of opening a new query each turn; Stop interrupts the turn but
// keeps the session alive; leaving the view (`sessions:endChat`) disposes it.
// Only one session is alive at a time — starting/opening another supersedes it.
let currentChatSession: ChatSession | null = null;

// Pending tool-approval requests, keyed by the requestId sent to the renderer.
// Each entry answers the Promise that `canUseTool` returned to the SDK, and
// converts the renderer's decision with the options of ITS ask — which is where
// a suppressed "Always allow" is refused whatever the renderer sent.
const pendingPermissions = new Map<string, (d: PermissionDecision) => void>();

// Resume default: the session file records no permission mode, so we pick a
// faithful default. `default` means "ask every time" — now that the SDK can
// actually prompt in-app via canUseTool, this matches the live terminal chat
// rather than silently bypassing or blocking. Callers may override.
const RESUME_PERMISSION_MODE = 'default';

// Resolve every still-pending approval as a denial and clear the map. Used when a
// turn is stopped or superseded so the SDK never hangs on an unanswered request.
function denyAllPending(message: string): void {
  for (const resolve of pendingPermissions.values()) {
    resolve({ kind: 'deny', message });
  }
  pendingPermissions.clear();
}

// Builds the `canUseTool` callback: forwards each request to the renderer and
// returns a Promise the matching `sessions:permissionResponse` settles. Honors
// the per-call abort signal by resolving as a denial.
function makeCanUseTool(event: Electron.IpcMainInvokeEvent, cwd: string): CanUseTool {
  return (toolName, input, options) =>
    new Promise<PermissionResult>(resolve => {
      const requestId = randomUUID();
      // The turn is now blocked on the user. Surface a notification when the app
      // is in the background (no-op when focused — the dialog below is enough).
      // Only the first request of a burst notifies: parallel tool calls fire
      // several canUseTool at once, and the renderer queues them behind a single
      // dialog anyway — one OS notification per pending request would just spam.
      if (pendingPermissions.size === 0) {
        emitChatNotification(
          'needs-attention',
          cwd,
          currentChatSession?.sessionId ?? '',
          'Claude is waiting for your approval',
          options.title || options.displayName || toolName
        );
      }
      // A dedup-guarded resolver: the first of {user response, abort, supersede}
      // to fire wins, the rest are no-ops.
      const settle = (r: PermissionResult) => {
        if (!pendingPermissions.has(requestId)) return;
        pendingPermissions.delete(requestId);
        resolve(r);
      };
      pendingPermissions.set(requestId, d => settle(toPermissionResult(d, options)));

      options.signal.addEventListener('abort', () =>
        settle({ behavior: 'deny', message: 'Aborted.' })
      );

      event.sender.send(
        'sessions:permissionRequest',
        // canUseTool can only fire while its session is the live one (a
        // supersede denies its pending requests), so the current pointer is it.
        toPermissionRequest(
          requestId,
          currentChatSession?.sessionId ?? '',
          toolName,
          input,
          options
        )
      );
    });
}

// Create and start a persistent ChatSession, wiring its stream to the renderer.
// `onTurnEnd` maps to the existing `chatDone` event (the renderer treats it as
// "turn finished": re-enable composer + refetch) — the session itself lives on.
// `onClosed` clears the live reference only when *this* session is still current
// (identity, not session id, so a freshly-resumed session isn't cleared by the
// disposed one it replaced). Sends are guarded against a torn-down webContents,
// which matters now a session outlives a single turn.
function launchSession(event: Electron.IpcMainInvokeEvent, params: ChatSessionParams): ChatSession {
  const send = (channel: string, ...args: unknown[]) => {
    if (!event.sender.isDestroyed()) event.sender.send(channel, ...args);
  };
  // `onClosed` self-references `session` to clear the live pointer only when it's
  // still the current one. The arrow is lazy (fired async, long after the ctor
  // returns), so referencing `session` inside its own initializer is safe.
  // Every stream event is enveloped with the session id (see the envelope
  // types in shared/chat-types.ts), so the renderer can drop stale events from
  // a superseded session instead of trusting arrival order.
  const session: ChatSession = new ChatSession(params, {
    onStarted: id => send('sessions:chatStarted', id),
    onChunk: text => send('sessions:chatChunk', { sessionId: session.sessionId, text }),
    onToolActivity: activity =>
      send('sessions:chatToolActivity', { sessionId: session.sessionId, activity }),
    onMessage: message => send('sessions:chatMessage', { sessionId: session.sessionId, message }),
    onError: message => {
      send('sessions:chatError', { sessionId: session.sessionId, error: message });
      // Surface the failure as a notification when the app is backgrounded (the
      // composer shows it inline when focused, so emitChatNotification no-ops there).
      emitChatNotification('error', params.cwd, session.sessionId, 'A chat turn failed', message);
      // A turn that errors out leaves any tool-approval requests it raised
      // dangling — their canUseTool Promises never settle, leaking the resolvers
      // and risking a stale dialog next turn. Deny them so the SDK unblocks and
      // the renderer's queue clears.
      denyAllPending('The turn ended with an error.');
    },
    onTurnEnd: summary => send('sessions:chatDone', { sessionId: session.sessionId, summary }),
    onContextUsage: usage => {
      if (currentChatSession === session) {
        send('sessions:chatContextUsage', { sessionId: session.sessionId, usage });
      }
    },
    onClosed: () => {
      // A deliberate teardown (endChat, supersede) clears or replaces the live
      // pointer before this fires. Reaching here with the pointer still intact
      // means the query died on its own (fatal stream error, CLI crash) — emit a
      // final `chatDone` so the renderer's composer doesn't stay stuck on "Stop"
      // with no turn ever ending.
      if (currentChatSession === session) {
        currentChatSession = null;
        send('sessions:chatDone', { sessionId: session.sessionId });
      }
    },
  });
  return session;
}

const PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions'] as const;
type ChatPermissionMode = (typeof PERMISSION_MODES)[number];
function asPermissionMode(m?: string): ChatPermissionMode {
  return PERMISSION_MODES.includes(m as ChatPermissionMode)
    ? (m as ChatPermissionMode)
    : RESUME_PERMISSION_MODE;
}

// The id the renderer gave a prompt's bubble, which the SDK writes as the row's
// own. Only a UUID — the SDK's type for it — is passed on; anything else is
// dropped and the CLI mints the id, as it did before.
function promptUuid(uuid: unknown): string | undefined {
  return isValidSessionId(uuid) ? uuid : undefined;
}

// A side question (`/btw`) on the live chat session — the same process, so the
// session's prompt cache is read rather than written again, and a turn in
// flight is no obstacle. Never a resume: a second process would re-write the
// whole context (see `side-question.ts`), so with no live session for this id
// the answer is an error that says so. `requestId` is the renderer's, so it can
// cancel what it asked; cancelling ends the question, never the session.
const sideQuestions = new Map<string, AbortController>();

/** Dispose the live SDK chat, if any, and deny what it was waiting on. */
export function releaseChatSession(reason: string): void {
  if (!currentChatSession) return;
  currentChatSession.dispose();
  currentChatSession = null;
  denyAllPending(reason);
}

export function registerChatIpc(): void {
  // Continue an existing session: `resume: sessionId` (no fork) appends to the same
  // transcript. Tool calls route through the in-app approval dialog via canUseTool.
  ipcMain.handle(
    'sessions:sendMessage',
    async (
      event,
      realPath: string,
      sessionId: string,
      message: string,
      model?: string,
      permissionMode?: string,
      messageUuid?: string
    ) => {
      try {
        const { existsSync, statSync } = await import('fs');
        if (!realPath || !existsSync(realPath) || !statSync(realPath).isDirectory()) {
          return err(
            `Project directory not found on disk: ${realPath}. The project may have been moved or deleted.`
          );
        }
        if (!sessionId) return err(new Error('Missing session id.'));
        // Validate the id before handing it to the SDK as `resume` (it resolves the
        // transcript file path from it), mirroring the terminal:create handler.
        if (!isValidSessionId(sessionId)) return err(new Error('Invalid session id.'));
        if (typeof message !== 'string' || !message.trim()) {
          return err(new Error('Cannot send an empty message.'));
        }

        const mode = asPermissionMode(permissionMode);
        // Same transcript already live: push into the warm query (applying any
        // model/permission switch first) so the turn rides the persistent session.
        const live = currentChatSession;
        if (live && live.sessionId === sessionId) {
          try {
            await live.setModel(model);
            await live.setPermissionMode(mode);
          } catch {
            // The live session was disposed mid-switch (a concurrent endChat/stop/
            // supersede); fall through to resume a fresh one below.
          }
          // Re-check identity after the awaits: a concurrent teardown could have
          // disposed or replaced the session between them, and sending into a
          // torn-down query would silently drop the message.
          if (currentChatSession === live) {
            live.send(message, promptUuid(messageUuid));
            return ok(null);
          }
        }
        // No live session for this transcript (or it was just superseded): supersede
        // whatever's running and resume this one into a fresh persistent query.
        currentChatSession?.dispose();
        denyAllPending('Superseded by a new request.');
        currentChatSession = launchSession(event, {
          cwd: realPath,
          resume: sessionId,
          model,
          permissionMode: mode,
          canUseTool: makeCanUseTool(event, realPath),
          env: claudeEnv(),
        });
        currentChatSession.send(message, promptUuid(messageUuid));
        return ok(null);
      } catch (e) {
        return err(e);
      }
    }
  );

  // Start a brand-new session: we pre-generate the session id (`crypto.randomUUID`)
  // and pass it as `sessionId`, so the new `~/.claude/projects/<hash>/<id>.jsonl` id
  // is known up front. We emit `sessions:chatStarted` immediately (no race in the
  // new-chat view), then run the turn — tool calls still flow through canUseTool.
  ipcMain.handle(
    'sessions:startMessage',
    async (
      event,
      realPath: string,
      message: string,
      model?: string,
      permissionMode?: string,
      messageUuid?: string
    ) => {
      try {
        const { existsSync, statSync } = await import('fs');
        if (!realPath || !existsSync(realPath) || !statSync(realPath).isDirectory()) {
          return err(
            `Project directory not found on disk: ${realPath}. The project may have been moved or deleted.`
          );
        }
        if (typeof message !== 'string' || !message.trim()) {
          return err(new Error('Cannot send an empty message.'));
        }

        currentChatSession?.dispose();
        denyAllPending('Superseded by a new request.');

        const id = randomUUID();
        event.sender.send('sessions:chatStarted', id);

        currentChatSession = launchSession(event, {
          cwd: realPath,
          sessionId: id,
          model,
          permissionMode: asPermissionMode(permissionMode),
          canUseTool: makeCanUseTool(event, realPath),
          env: claudeEnv(),
        });
        currentChatSession.send(message, promptUuid(messageUuid));
        return ok(null);
      } catch (e) {
        return err(e);
      }
    }
  );

  // The renderer's verdict on a pending approval. Settling resolves the Promise the
  // SDK's canUseTool is awaiting; an unknown requestId (already aborted) is a no-op.
  ipcMain.handle(
    'sessions:permissionResponse',
    async (_event, requestId: string, decision: PermissionDecision) => {
      const resolve = pendingPermissions.get(requestId);
      if (resolve) resolve(decision);
      return ok(null);
    }
  );

  // Stop the in-flight turn with the SDK's native interrupt: the turn ends (the SDK
  // emits a `result`, so the composer re-enables) but the session stays alive and
  // warm — the user can keep chatting, unlike the old kill. Pending approvals are
  // denied first so the interrupted turn never hangs on an unanswered one.
  ipcMain.handle('sessions:stopMessage', async () => {
    denyAllPending('Stopped by the user.');
    try {
      await currentChatSession?.interrupt();
    } catch {
      // interrupt() can race the turn's natural end (query already closed); the
      // stop still achieved its goal, so don't reject the invoke over it.
    }
    return ok(null);
  });

  // Tear the persistent session down when the chat view unmounts (back, or switch
  // session/project). Disposing aborts the query and closes the input generator;
  // the next message in any view resumes from disk into a fresh session.
  ipcMain.handle('sessions:endChat', async () => {
    currentChatSession?.dispose();
    currentChatSession = null;
    denyAllPending('Session closed.');
    return ok(null);
  });

  handleIpc(
    'sessions:sideQuestion',
    async (sessionId: unknown, question: unknown, history: unknown, requestId: unknown) => {
      if (typeof requestId !== 'string' || !requestId) throw new Error('Missing request id');
      if (sideQuestions.has(requestId)) throw new Error('Request already running');
      const request = parseSideQuestionRequest(sessionId, question, history);
      const session = currentChatSession;
      if (!session || session.sessionId !== request.sessionId) {
        throw new Error(
          'No live chat for this session — send a message first, then ask with /btw.'
        );
      }
      const abort = new AbortController();
      sideQuestions.set(requestId, abort);
      try {
        return await session.askSideQuestion(request.question, request.history, abort.signal);
      } finally {
        sideQuestions.delete(requestId);
      }
    }
  );

  ipcMain.handle('sessions:cancelSideQuestion', async (_event, requestId: unknown) => {
    if (typeof requestId === 'string') sideQuestions.get(requestId)?.abort();
    return ok(null);
  });
}
