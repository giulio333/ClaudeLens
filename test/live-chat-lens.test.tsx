// @vitest-environment jsdom
//
// The SDK chat reads like the Lens (#304). The same conversation the Lens
// draws from disk is drawn here from the stream, by the same column: a
// tool-only Edit folds into the turn before it with its diff at the foot, a
// skill run opens over the conversation, the reply being streamed sits under
// the list rather than in it, and the pill states spend only once the session
// has a row to read it from. A detail never hides an approval, and never costs
// the user what they were typing.

import { StrictMode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeContext } from '../src/hooks/useTheme';
import { LiveChatView } from '../src/components/project/chat/LiveChatView';
import type {
  ActiveSession,
  ChatMessage,
  SessionSummary,
  TeamDetail,
  TeamMemberInfo,
  TeamSummary,
} from '../src/types';
import {
  installFakeElectronAPI,
  ok,
  permissionRequest,
  sessionSummary,
  type FakeBridge,
} from './helpers/fake-electron-api';

const PROJECT = { hash: '-projects-acme', realPath: '/projects/acme' };
const SESSION = '0f3c9a21-4b7d-4e2a-9c11-5d6e7f8a9b0c';
const AT = '2026-10-08T10:00:00.000Z';
const MODEL = 'claude-sonnet-5';

/** One turn as the stream delivers it: the text, the Edit on a message of its
 *  own, its result, then a skill run and its result. */
const TURN: ChatMessage[] = [
  {
    uuid: 'a1',
    role: 'assistant',
    timestamp: AT,
    model: MODEL,
    content: [{ type: 'text', text: 'I will fix the import.' }],
  },
  {
    uuid: 'a2',
    role: 'assistant',
    timestamp: AT,
    model: MODEL,
    content: [
      {
        type: 'tool_use',
        id: 'toolu_edit1',
        name: 'Edit',
        input: { file_path: '/projects/acme/src/a.ts', old_string: 'b', new_string: 'c' },
      },
    ],
  },
  {
    uuid: 'r1',
    role: 'user',
    timestamp: AT,
    content: [
      { type: 'tool_result', toolUseId: 'toolu_edit1', content: 'updated', isError: false },
    ],
  },
  {
    uuid: 'a3',
    role: 'assistant',
    timestamp: AT,
    model: MODEL,
    content: [{ type: 'tool_use', id: 'toolu_skill1', name: 'Skill', input: { skill: 'deploy' } }],
  },
  {
    uuid: 'r2',
    role: 'user',
    timestamp: AT,
    content: [
      {
        type: 'tool_result',
        toolUseId: 'toolu_skill1',
        content: 'Launching skill: deploy',
        isError: false,
      },
    ],
  },
];

let bridge: FakeBridge;
let queryClient: QueryClient;

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  // The windowed transcript sizes itself off its scroll box, which jsdom does not lay out.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    bottom: 900,
    right: 1200,
    width: 1200,
    height: 900,
    toJSON: () => ({}),
  } as DOMRect);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200);
  // react-virtual 3.14.31+ reads the scroll box off clientWidth/clientHeight instead.
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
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
      unobserve() {}
      disconnect() {}
    }
  );
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  Element.prototype.scrollIntoView = vi.fn();
  localStorage.clear();
  bridge = installFakeElectronAPI();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  Object.assign(bridge.api, {
    skills: { getAll: vi.fn(async () => ok([])) },
    plugins: { getAll: vi.fn(async () => ok([])) },
    agents: { getGlobal: vi.fn(async () => ok([])), getByProject: vi.fn(async () => ok([])) },
  });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  bridge.restore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(resumeSession?: SessionSummary, onOpenChat?: (session: SessionSummary) => void) {
  return render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <ThemeContext.Provider
          value={{ preference: 'light', resolved: 'light', setPreference: vi.fn() }}
        >
          <LiveChatView
            project={PROJECT}
            resumeSession={resumeSession}
            onBack={vi.fn()}
            onOpenChat={onOpenChat}
          />
        </ThemeContext.Provider>
      </QueryClientProvider>
    </StrictMode>
  );
}

// The composer's input — the rail's notes are text boxes too.
const input = () =>
  screen.getAllByRole('textbox').find(el => !el.closest('aside')) as HTMLTextAreaElement;
const spend = () => screen.getByLabelText('Session spend detail').textContent;
const detail = () => screen.queryByRole('region', { name: 'Detail' });

async function send(text: string) {
  fireEvent.change(input(), { target: { value: text } });
  await act(async () => {
    fireEvent.keyDown(input(), { key: 'Enter' });
  });
}

/** Send the first prompt of a new chat; the SDK then reports its session id. */
async function startTurn(text = 'Fix the import.') {
  await send(text);
  act(() => bridge.channels.chatStarted.emit(SESSION));
}

function stream(messages: ChatMessage[]) {
  act(() => {
    for (const message of messages)
      bridge.channels.chatMessage.emit({ sessionId: SESSION, message });
  });
}

function endTurn() {
  act(() => bridge.channels.chatDone.emit({ sessionId: SESSION }));
}

async function openSkillRun() {
  fireEvent.click(await screen.findByRole('button', { name: 'Skill tool — expand details' }));
  fireEvent.click(screen.getByRole('button', { name: /View output/ }));
}

describe('reading a streamed turn', () => {
  it('opens Mission Control once the SDK reports a session and preserves the draft', async () => {
    bridge.api.sessions.getChat.mockResolvedValue(ok(TURN));
    mount();
    expect(screen.queryByRole('button', { name: 'Show Mission Control' })).toBeNull();
    await startTurn();
    endTurn();
    fireEvent.change(input(), { target: { value: 'Keep this draft' } });

    fireEvent.click(await screen.findByRole('button', { name: 'Show Mission Control' }));
    expect(screen.getByRole('separator', { name: 'Resize panel' })).toBeTruthy();
    const rail = screen.getByRole('complementary', { name: 'Mission Control' });
    expect(await within(rail).findByText('a.ts')).toBeTruthy();
    expect(bridge.api.sessions.getChat).toHaveBeenCalledWith(PROJECT.hash, `${SESSION}.jsonl`);
    expect(input().value).toBe('Keep this draft');

    fireEvent.click(screen.getByRole('button', { name: 'Hide Mission Control' }));
    expect(screen.queryByRole('separator', { name: 'Resize panel' })).toBeNull();
    expect(input().value).toBe('Keep this draft');
  });

  it('shows the files the chat read on the left edge, as the Lens does', async () => {
    mount();
    await startTurn();
    expect(screen.queryByRole('navigation', { name: 'Files read' })).toBeNull();
    stream([
      {
        uuid: 'b1',
        role: 'assistant',
        timestamp: AT,
        model: MODEL,
        content: [
          {
            type: 'tool_use',
            id: 'toolu_read1',
            name: 'Read',
            input: { file_path: '/projects/acme/src/b.ts' },
          },
        ],
      },
      {
        uuid: 'b2',
        role: 'user',
        timestamp: AT,
        content: [
          {
            type: 'tool_result',
            toolUseId: 'toolu_read1',
            content: '1\u2192export const b = 1;',
            isError: false,
          },
        ],
      },
    ]);
    endTurn();
    expect(await screen.findByRole('navigation', { name: 'Files read' })).toBeTruthy();
  });

  it("shows a tool-only Edit's diff at the foot of the turn before it", async () => {
    mount();
    await startTurn();
    stream(TURN);
    endTurn();
    expect(await screen.findByText('Updated')).toBeTruthy();
    expect(screen.getByText('a.ts')).toBeTruthy();
  });

  it('draws the reply being streamed under the list, never as a row of it', async () => {
    const { container } = mount();
    await startTurn();
    act(() => bridge.channels.chatChunk.emit({ sessionId: SESSION, text: 'Looking at it' }));
    const live = container.querySelector('.cl-turn--live');
    const list = container.querySelector('.cl-vlist');
    expect(live).not.toBeNull();
    expect(list).not.toBeNull();
    expect(live!.closest('.cl-vlist')).toBeNull();
    expect(list!.compareDocumentPosition(live!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps a resume seed that lands after the first send above that turn', async () => {
    type Seed = { data: ChatMessage[] | null; error: string | null };
    let resolveSeed!: (r: Seed) => void;
    bridge.api.sessions.getChat.mockReturnValue(
      new Promise<Seed>(r => {
        resolveSeed = r;
      })
    );
    mount(sessionSummary({ filename: `${SESSION}.jsonl` }));
    await send('Next step.');
    stream([
      {
        uuid: 'a9',
        role: 'assistant',
        timestamp: AT,
        model: MODEL,
        content: [{ type: 'text', text: 'On it.' }],
      },
    ]);
    endTurn();
    await act(async () => {
      resolveSeed(
        ok<ChatMessage[]>([
          {
            uuid: 's1',
            role: 'user',
            timestamp: AT,
            content: [{ type: 'text', text: 'Earlier question' }],
          },
          {
            uuid: 's2',
            role: 'assistant',
            timestamp: AT,
            model: MODEL,
            content: [{ type: 'text', text: 'Earlier answer' }],
          },
        ])
      );
    });
    const text = document.body.textContent ?? '';
    expect(text.indexOf('Earlier answer')).toBeGreaterThan(-1);
    expect(text.indexOf('Earlier answer')).toBeLessThan(text.indexOf('Next step.'));
    expect(text.indexOf('Next step.')).toBeLessThan(text.indexOf('On it.'));
  });
});

describe('the pill', () => {
  it('prints a dash for spend until the session has a row, then its figure', async () => {
    bridge.api.sessions.listByProject.mockResolvedValue(
      ok([sessionSummary({ filename: `${SESSION}.jsonl`, estimatedCost: 0.42 })])
    );
    mount();
    await waitFor(() => expect(bridge.api.sessions.listByProject).toHaveBeenCalled());
    expect(spend()).toBe('—');
    await startTurn();
    await waitFor(() => expect(spend()).toBe('$0.42'));
  });

  it('is lifted over a composer locked by a terminal session', async () => {
    bridge.api.live.getActiveSessions.mockResolvedValue(
      ok([{ pid: 4242, sessionId: SESSION, cwd: PROJECT.realPath } as ActiveSession])
    );
    const { container } = mount(sessionSummary({ filename: `${SESSION}.jsonl` }));
    await waitFor(() => expect(container.querySelector('[data-composer-lock]')).not.toBeNull());
  });
});

describe('a detail over the conversation', () => {
  it('opens a skill run, and Esc closes it', async () => {
    mount();
    await startTurn();
    stream(TURN);
    endTurn();
    await openSkillRun();
    expect(detail()).not.toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(detail()).toBeNull();
  });

  it('closes when a tool asks for approval, so the approval is never behind it', async () => {
    mount();
    await startTurn();
    stream(TURN);
    endTurn();
    await openSkillRun();
    act(() => bridge.channels.permissionRequest.emit(permissionRequest('p1', SESSION)));
    expect(detail()).toBeNull();
  });

  it('keeps the draft typed in the composer', async () => {
    mount();
    await startTurn();
    stream(TURN);
    endTurn();
    fireEvent.change(input(), { target: { value: 'half a thought' } });
    await openSkillRun();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(input().value).toBe('half a thought');
  });
});

/** A resumed session that moved to another branch before Claude asked a
 *  question: the column draws a branch marker the rail's read does not have,
 *  so the two number the question's turn differently. */
const ASKED: ChatMessage[] = [
  {
    uuid: 'q1',
    role: 'user',
    timestamp: AT,
    gitBranch: 'main',
    content: [{ type: 'text', text: 'Set up storage.' }],
  },
  {
    uuid: 'q2',
    role: 'assistant',
    timestamp: AT,
    model: MODEL,
    gitBranch: 'main',
    content: [{ type: 'text', text: 'Storage is on main.' }],
  },
  {
    uuid: 'q3',
    role: 'user',
    timestamp: AT,
    gitBranch: 'feature',
    content: [{ type: 'text', text: 'Now pick a database.' }],
  },
  {
    uuid: 'q4',
    role: 'assistant',
    timestamp: AT,
    model: MODEL,
    gitBranch: 'feature',
    content: [
      { type: 'text', text: 'Two options here.' },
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
    uuid: 'q5',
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

/** A team this chat leads: its "open chat" names this very session. */
const TEAM: TeamSummary = {
  teamName: 'docs-crew',
  displayName: 'Docs crew',
  sessionId: SESSION,
  filename: `${SESSION}.jsonl`,
  sessionIds: [SESSION],
  createdAt: 0,
  lastActivity: 0,
  hasConfig: true,
  memberCount: 1,
  memberNames: ['writer'],
  memberColors: ['blue'],
  transcriptCount: 0,
  memberTokens: [0],
  totalTokens: 0,
  messageCount: 0,
  leadSessionIdFromConfig: SESSION,
};

const WRITER: TeamMemberInfo = {
  name: 'writer',
  color: 'blue',
  model: MODEL,
  description: 'Writes the docs',
  prompt: '',
  joinedAt: 0,
  planModeRequired: false,
  permissionMode: 'default',
  cwd: PROJECT.realPath,
  source: 'config-only',
  transcripts: [],
  messageCount: 0,
  toolCallCount: 0,
  totalTokens: 0,
};

describe('Mission Control beside the chat', () => {
  const rail = () => screen.getByRole('complementary', { name: 'Mission Control' });

  async function openRail() {
    fireEvent.click(await screen.findByRole('button', { name: 'Show Mission Control' }));
    return rail();
  }

  async function openNotes() {
    fireEvent.click(within(rail()).getByRole('button', { name: /^Notes/ }));
    return within(rail()).findByRole('button', { name: '→ prompt' });
  }

  it('adds a note to the draft from behind a detail, closing the detail first', async () => {
    bridge.api.notes.get.mockResolvedValue(ok('Run the tests'));
    mount();
    await startTurn();
    stream(TURN);
    endTurn();
    await openRail();
    const use = await openNotes();
    await openSkillRun();
    expect(detail()).not.toBeNull();

    await act(async () => {
      fireEvent.click(use);
    });

    expect(detail()).toBeNull();
    expect(input().value).toBe('Run the tests');
  });

  it("turns the rail's prompt buttons off while a turn runs", async () => {
    bridge.api.notes.get.mockResolvedValue(ok('Run the tests'));
    mount();
    await startTurn();
    await openRail();
    expect(((await openNotes()) as HTMLButtonElement).disabled).toBe(true);

    endTurn();

    const use = within(rail()).getByRole('button', { name: '→ prompt' }) as HTMLButtonElement;
    expect(use.disabled).toBe(false);
  });

  it('says the session is idle once a turn has run here, and not before', async () => {
    mount(sessionSummary({ filename: `${SESSION}.jsonl` }));
    await openRail();
    expect(rail().querySelector('[title="Session is not running"]')).not.toBeNull();

    await send('Next step.');
    expect(rail().querySelector('[title="Session is working"]')).not.toBeNull();

    endTurn();
    expect(rail().querySelector('[title="Session is idle"]')).not.toBeNull();
  });

  it("finds a question's turn by its message, not by the rail's count of turns", async () => {
    bridge.api.sessions.getChat.mockResolvedValue(ok(ASKED));
    const scrollTo = vi.fn();
    HTMLElement.prototype.scrollTo = scrollTo as unknown as HTMLElement['scrollTo'];
    // The virtualizer clamps a jump to scrollHeight, which jsdom leaves at 0.
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(100_000);
    mount(sessionSummary({ filename: `${SESSION}.jsonl` }));
    const asked = (await screen.findByText('Two options here.')).closest('.cl-vrow') as HTMLElement;
    const before = screen.getByText('Now pick a database.').closest('.cl-vrow') as HTMLElement;
    expect(asked.style.top).not.toBe(before.style.top);
    await openRail();
    scrollTo.mockClear();

    fireEvent.click(await within(rail()).findByText('Which database?'));

    expect(scrollTo).toHaveBeenCalledWith(
      expect.objectContaining({ top: parseFloat(asked.style.top) })
    );
  });

  it("closes a team's detail rather than reopen the chat it is in", async () => {
    const onOpenChat = vi.fn();
    bridge.api.sessions.listByProject.mockResolvedValue(
      ok([sessionSummary({ filename: `${SESSION}.jsonl` })])
    );
    Object.assign(bridge.api, {
      teams: {
        getByProject: vi.fn(async () => ok([TEAM])),
        getDetail: vi.fn(async () =>
          ok<TeamDetail>({ ...TEAM, members: [WRITER], events: [], configPath: null })
        ),
      },
    });
    mount(undefined, onOpenChat);
    await startTurn();
    endTurn();
    await openRail();
    fireEvent.click(await within(rail()).findByText('Docs crew'));
    expect(detail()).not.toBeNull();

    fireEvent.click(await screen.findByRole('button', { name: 'open chat →' }));

    expect(detail()).toBeNull();
    expect(onOpenChat).not.toHaveBeenCalled();
  });
});

it('leaves no subscription behind', () => {
  const { unmount } = mount();
  unmount();
  for (const channel of [
    bridge.channels.chatStarted,
    bridge.channels.chatChunk,
    bridge.channels.chatMessage,
    bridge.channels.chatDone,
    bridge.channels.permissionRequest,
  ]) {
    expect(channel.listenerCount).toBe(0);
  }
});
