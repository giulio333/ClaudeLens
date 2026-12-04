import { beforeEach, expect, it, vi } from 'vitest';
import { readActiveSessions } from '../electron/modules/sessions-registry-reader';
import { reserveTerminalResume } from '../electron/modules/terminal-manager';

vi.mock('../electron/modules/sessions-registry-reader', () => ({ readActiveSessions: vi.fn() }));

const SESSION_ID = '11111111-2222-3333-4444-555555555555';
const readRegistry = vi.mocked(readActiveSessions);

beforeEach(() => readRegistry.mockReset().mockResolvedValue([]));

it('blocks a session that is already open externally and can be retried after it closes', async () => {
  readRegistry.mockResolvedValueOnce([
    { pid: 123, sessionId: SESSION_ID, cwd: '/project', status: 'idle', source: 'registry' },
  ]);
  await expect(reserveTerminalResume(SESSION_ID)).rejects.toThrow('already running');
  const release = await reserveTerminalResume(SESSION_ID);
  release();
});

it('blocks a concurrent resume before the first PTY appears in the registry', async () => {
  const first = reserveTerminalResume(SESSION_ID);
  await expect(reserveTerminalResume(SESSION_ID)).rejects.toThrow('already running');
  const release = await first;
  await expect(reserveTerminalResume(SESSION_ID)).rejects.toThrow('already running');
  expect(readRegistry).toHaveBeenCalledTimes(1);
  release();
  const releaseRetry = await reserveTerminalResume(SESSION_ID);
  releaseRetry();
});
