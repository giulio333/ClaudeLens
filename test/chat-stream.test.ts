import {
  noteMessage,
  compactBoundaryNote,
  summarizeResult,
  summarizeContextUsage,
  isPromptEcho,
  isSubagentTraffic,
  userTurn,
  streamedChatMessage,
} from '../electron/modules/chat-stream';
import { isPersistableMessageUuid } from '../src/components/project/chat/highlights';
import type { ChatMessage } from '../electron/shared/chat-types';

function userMessage(content: ChatMessage['content']): ChatMessage {
  return { uuid: 'u1', role: 'user', timestamp: '2026-01-01T00:00:00Z', content };
}

describe('noteMessage', () => {
  it('builds a synthetic assistant note with a single text block', () => {
    const note = noteMessage('Context compacted.');
    expect(note.role).toBe('assistant');
    expect(note.model).toBe('<synthetic>');
    expect(note.content).toEqual([{ type: 'text', text: 'Context compacted.' }]);
    expect(note.uuid).toBeTruthy();
    expect(Date.parse(note.timestamp)).not.toBeNaN();
  });

  it('mints a fresh uuid per note (notes must not dedupe against each other)', () => {
    expect(noteMessage('a').uuid).not.toBe(noteMessage('a').uuid);
  });
});

describe('compactBoundaryNote', () => {
  it('includes token count and trigger when present', () => {
    expect(compactBoundaryNote(153000, 'auto')).toBe(
      'Context compacted — was ~153,000 tokens (auto).'
    );
  });

  it('degrades to the bare note when metadata is missing', () => {
    expect(compactBoundaryNote()).toBe('Context compacted.');
    expect(compactBoundaryNote(undefined, 'manual')).toBe('Context compacted (manual).');
    expect(compactBoundaryNote(1000)).toBe('Context compacted — was ~1,000 tokens.');
  });
});

describe('summarizeResult', () => {
  it('keeps the most recent pricing basis per model with recorded costs', () => {
    const summary = summarizeResult({
      modelUsage: {
        legacy: { costUSD: 0.1 },
        configured: { costUSD: 0.2, costBasis: 'managed' },
        unmatched: { costUSD: 0.3, costBasis: 'unknown' },
        invalid: { costUSD: '1', costBasis: 'list' },
      },
    });
    expect(summary.pricingByModel).toEqual([
      { model: 'legacy', basis: 'list' },
      { model: 'configured', basis: 'managed' },
      { model: 'unmatched', basis: 'unknown' },
    ]);
  });

  it('keeps the UUIDs of every user message consumed by the turn', () => {
    expect(
      summarizeResult({ user_message_uuid: 'second', user_message_uuids: ['first', 'second'] })
        .userMessageUuids
    ).toEqual(['first', 'second']);
    expect(summarizeResult({ user_message_uuid: 'only' }).userMessageUuids).toEqual(['only']);
    expect(summarizeResult({ user_message_uuids: [false, ''] }).userMessageUuids).toBeUndefined();
  });

  it('maps a full SDK result message', () => {
    expect(
      summarizeResult({
        total_cost_usd: 0.42,
        num_turns: 3,
        usage: {
          input_tokens: 100,
          output_tokens: 200,
          cache_read_input_tokens: 300,
          cache_creation_input_tokens: 400,
        },
        modelUsage: { 'claude-sonnet-4-6': {}, 'claude-haiku-4-5': {} },
      })
    ).toEqual({
      totalCostUsd: 0.42,
      inputTokens: 100,
      outputTokens: 200,
      cacheReadTokens: 300,
      cacheWriteTokens: 400,
      numTurns: 3,
      models: ['claude-sonnet-4-6', 'claude-haiku-4-5'],
    });
  });

  it('degrades missing or malformed fields to 0 / [] instead of throwing', () => {
    const zero = {
      totalCostUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      numTurns: 0,
      models: [],
    };
    expect(summarizeResult({})).toEqual(zero);
    expect(summarizeResult(null)).toEqual(zero);
    expect(summarizeResult(undefined)).toEqual(zero);
    // A field with the wrong runtime type must not leak through.
    expect(summarizeResult({ total_cost_usd: '0.42', usage: { input_tokens: '9' } })).toEqual(zero);
  });
});

it('keeps the partial text and interruption flag of an aborted assistant frame', () => {
  const message = streamedChatMessage({
    type: 'assistant',
    uuid: 'partial',
    aborted: true,
    message: { content: [{ type: 'text', text: 'Partial response' }] },
  });
  expect(message).toMatchObject({
    aborted: true,
    content: [{ type: 'text', text: 'Partial response' }],
  });
});

describe('summarizeContextUsage', () => {
  it('uses the SDK compaction window and preserves over-limit usage', () => {
    const usage = { totalTokens: 410000, rawMaxTokens: 400000, maxTokens: 1000000 };
    expect(summarizeContextUsage(usage)).toEqual({ usedTokens: 410000, windowTokens: 400000 });
    expect(summarizeContextUsage({ totalTokens: 0, rawMaxTokens: 0 })).toBeNull();
    expect(summarizeContextUsage({ totalTokens: NaN, rawMaxTokens: 200000 })).toBeNull();
  });
});

describe('isPromptEcho', () => {
  it('flags a plain-text user message (the echoed prompt)', () => {
    expect(isPromptEcho(userMessage([{ type: 'text', text: 'hello' }]))).toBe(true);
  });

  it('keeps a tool_result-bearing user message', () => {
    expect(
      isPromptEcho(
        userMessage([{ type: 'tool_result', toolUseId: 't1', content: 'ok', isError: false }])
      )
    ).toBe(false);
  });

  it('never flags assistant messages', () => {
    expect(
      isPromptEcho({
        uuid: 'a1',
        role: 'assistant',
        timestamp: '2026-01-01T00:00:00Z',
        content: [{ type: 'text', text: 'hi' }],
      })
    ).toBe(false);
  });
});

describe('isSubagentTraffic', () => {
  it('flags messages carrying a parent_tool_use_id', () => {
    expect(isSubagentTraffic({ type: 'assistant', parent_tool_use_id: 'toolu_1' })).toBe(true);
  });

  it('keeps main-conversation messages (null or absent parent)', () => {
    expect(isSubagentTraffic({ type: 'assistant', parent_tool_use_id: null })).toBe(false);
    expect(isSubagentTraffic({ type: 'assistant' })).toBe(false);
  });
});

describe('userTurn', () => {
  it('carries the uuid the renderer gave the prompt, which the SDK writes as the row id', () => {
    expect(userTurn('hello', '6f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5')).toEqual({
      type: 'user',
      message: { role: 'user', content: 'hello' },
      parent_tool_use_id: null,
      uuid: '6f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5',
    });
  });

  it('leaves the id to the SDK when there is none', () => {
    expect(userTurn('hello')).not.toHaveProperty('uuid');
  });
});

describe('messages that never reach the transcript', () => {
  // A highlight is stored under the message's uuid and found again on a reread.
  // Output that is never written to disk must not be highlightable, or the
  // highlight is orphaned the moment the session is reopened.
  it('mints a note that cannot anchor a highlight', () => {
    expect(isPersistableMessageUuid(noteMessage('Context compacted.').uuid)).toBe(false);
  });

  it('marks a streamed slash-command output, which Claude Code writes only as a placeholder', () => {
    const streamed = streamedChatMessage({
      type: 'assistant',
      uuid: '7d2e4f60-1a2b-4c3d-8e9f-a0b1c2d3e4f5',
      message: {
        role: 'assistant',
        model: '<synthetic>',
        content: [{ type: 'text', text: '## Context Usage' }],
      },
    });
    expect(streamed && isPersistableMessageUuid(streamed.uuid)).toBe(false);
  });

  it('keeps the id of a model turn, which is written as it streamed', () => {
    const streamed = streamedChatMessage({
      type: 'assistant',
      uuid: '7d2e4f60-1a2b-4c3d-8e9f-a0b1c2d3e4f5',
      message: {
        role: 'assistant',
        model: 'claude-sonnet-5',
        content: [{ type: 'text', text: 'Hi' }],
      },
    });
    expect(streamed?.uuid).toBe('7d2e4f60-1a2b-4c3d-8e9f-a0b1c2d3e4f5');
  });
});
