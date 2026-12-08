// IPC: live (the session registry and the transcript watch).

import { ipcMain } from 'electron';

import { readActiveSessions } from '../modules/sessions-registry-reader';
import { getBgSessions } from '../modules/bg-sessions-reader';
import { startLiveMonitor, stopLiveMonitor } from '../modules/live-monitor';
import { getSessionActivity } from '../modules/session-tails';
import { err, handleIpc, ok, projectDir } from './kit';

export function registerLiveIpc(): void {
  // ─── Live Monitor IPC ─────────────────────────────────────────────────────────

  handleIpc('live:getActiveSessions', async () => {
    return await readActiveSessions();
  });

  handleIpc('live:getSessions', async () => {
    return getBgSessions();
  });

  // What each live session is doing right now (Monitor). Deliberately NOT joined
  // with the registry here: the renderer already receives `ActiveSession[]` on its
  // own push channel, and shipping a second copy of it would make two channels
  // disagree about the same session for one debounce window.
  handleIpc('live:getActivity', async () => {
    return getSessionActivity();
  });

  ipcMain.handle('live:startWatch', async (event, hash: string, sessionId?: string) => {
    try {
      const send = (channel: string, payload: unknown) => {
        if (!event.sender.isDestroyed()) event.sender.send(channel, payload);
      };
      const status = await startLiveMonitor({
        projectPath: projectDir(hash),
        sessionId: sessionId ?? null,
        onEvent: liveEvent => send('live:event', liveEvent),
        // A requested session can be published by the registry before its
        // transcript exists, so the monitor may start out waiting for the exact
        // file. When it appears, the renderer has to hear about it: the answer to
        // `startWatch` was `pending` and nothing else would ever correct it.
        onStatus: liveStatus => send('live:watchStatus', liveStatus),
      });
      // `started` is kept for the renderer's older reading of this call; `state`
      // is the honest one — `pending` is neither started nor a failure.
      return ok({ started: status.state === 'tailing', ...status });
    } catch (e) {
      return err(e);
    }
  });

  ipcMain.handle('live:stopWatch', async () => {
    stopLiveMonitor();
    return ok(null);
  });
}
