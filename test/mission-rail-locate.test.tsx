// @vitest-environment jsdom
//
// A rail row that points at a turn names the turn's message, never its number.
// The column it scrolls numbers its turns over a list of its own — a branch
// marker there is a turn the rail's read has not got, and the SDK chat's column
// is the stream, not the disk — so a number lands one turn off after a branch
// change. The column finds the message itself (`jumpToMessage` in
// `TranscriptBody`, covered with a branch marker in live-chat-lens.test.tsx).

import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../src/types';
import { ThemeContext } from '../src/hooks/useTheme';
import { MissionRail } from '../src/components/project/terminal/MissionRail';
import { installFakeElectronAPI, type FakeBridge } from './helpers/fake-electron-api';

const AT = '2026-10-08T10:00:00.000Z';

/** The session moves to another branch, then Claude asks a question. */
const ASKED: ChatMessage[] = [
  {
    uuid: 'm1',
    role: 'user',
    timestamp: AT,
    gitBranch: 'main',
    content: [{ type: 'text', text: 'Set up storage.' }],
  },
  {
    uuid: 'm2',
    role: 'user',
    timestamp: AT,
    gitBranch: 'feature',
    content: [{ type: 'text', text: 'Now pick a database.' }],
  },
  {
    uuid: 'm3',
    role: 'assistant',
    timestamp: AT,
    gitBranch: 'feature',
    content: [
      {
        type: 'tool_use',
        id: 'toolu_ask1',
        name: 'AskUserQuestion',
        input: {
          questions: [
            {
              question: 'Which database?',
              header: 'Database',
              multiSelect: false,
              options: [
                { label: 'Postgres', description: 'A server' },
                { label: 'SQLite', description: 'A file' },
              ],
            },
          ],
        },
      },
    ],
  },
  {
    uuid: 'm4',
    role: 'user',
    timestamp: AT,
    gitBranch: 'feature',
    content: [
      {
        type: 'tool_result',
        toolUseId: 'toolu_ask1',
        content: 'User has answered your questions: "Which database?"="Postgres".',
        isError: false,
      },
    ],
  },
];

let bridge: FakeBridge;
let client: QueryClient;

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
  bridge = installFakeElectronAPI();
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
});

afterEach(() => {
  cleanup();
  client.clear();
  bridge.restore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("locates a question by its turn's message", async () => {
  const onLocateMessage = vi.fn();
  render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <ThemeContext.Provider
          value={{ preference: 'light', resolved: 'light', setPreference: vi.fn() }}
        >
          {/* A remote pane: the rail reads the transcript it is handed and
              nothing of this machine, which is all this claim needs. */}
          <MissionRail
            hash="remote:host-1"
            sessionId="session-r"
            realPath="/projects/acme"
            width={380}
            onWidthChange={vi.fn()}
            onOpenTool={vi.fn()}
            onOpenChange={vi.fn()}
            onOpenAgent={vi.fn()}
            onOpenSkillDef={vi.fn()}
            onOpenAgentDef={vi.fn()}
            onOpenTeam={vi.fn()}
            onLocateMessage={onLocateMessage}
            onUsePrompt={vi.fn(async () => {})}
            remote={{ hostName: 'devbox', messages: ASKED, status: 'idle', summary: null }}
          />
        </ThemeContext.Provider>
      </QueryClientProvider>
    </StrictMode>
  );

  fireEvent.click(await screen.findByText('Which database?'));

  expect(onLocateMessage).toHaveBeenCalledWith('m3');
  expect(onLocateMessage).toHaveBeenCalledTimes(1);
});
