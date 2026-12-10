import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readProjectFileHistory } from '../electron/modules/file-history';
import { changeRows } from '../src/components/project/chat/file-view';

const root = '/work/example';
const stamp = '2026-10-12T13:00:00Z';
let dir: string;
let transcripts: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cl-file-history-'));
  transcripts = join(dir, 'sessions');
  await mkdir(transcripts);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

function tool(
  id: string,
  name: string,
  input: Record<string, unknown>,
  result?: { content?: string; failed?: boolean; detail?: unknown }
): string {
  const assistant = {
    type: 'assistant',
    uuid: id,
    cwd: root,
    timestamp: stamp,
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
  };
  const response = {
    type: 'user',
    uuid: `result-${id}`,
    cwd: root,
    timestamp: stamp,
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: id,
          content: result?.content ?? 'OK',
          is_error: result?.failed ?? false,
        },
      ],
    },
    toolUseResult: result?.detail,
  };
  return [assistant, ...(result ? [response] : [])].map(row => JSON.stringify(row) + '\n').join('');
}

describe('project file history', () => {
  it('groups reads and confirmed edits by session, with only the requested diffs', async () => {
    await writeFile(
      join(transcripts, 'edits.jsonl'),
      [
        tool(
          'edit',
          'Edit',
          { file_path: `${root}/src/demo.ts`, old_string: 'old', new_string: 'new' },
          {}
        ),
        tool('read', 'Read', { file_path: './src/demo.ts' }, { content: 'read output' }),
        tool(
          'overwrite',
          'Write',
          { file_path: 'src/demo.ts', content: 'replacement' },
          { content: 'The file has been updated.' }
        ),
        tool('other', 'Edit', { file_path: 'test/demo.ts', old_string: 'x', new_string: 'y' }, {}),
        tool('pending', 'Read', { file_path: 'src/demo.ts' }),
        tool(
          'failed',
          'Edit',
          { file_path: 'src/demo.ts', old_string: 'foo', new_string: 'bar' },
          { failed: true }
        ),
      ].join('')
    );
    await writeFile(
      join(transcripts, 'reader.jsonl'),
      tool('read-only', 'Read', { file_path: 'src/demo.ts' }, {})
    );

    const { sessions, unreadable } = await readProjectFileHistory(dir, root, 'src/demo.ts');
    expect(unreadable).toBe(0);
    expect(sessions).toHaveLength(2);
    const edit = sessions.find(row => row.session.filename === 'edits.jsonl')!;
    expect(edit.otherFiles).toBe(1);
    expect(edit.turns.map(t => [t.messageUuid, t.file.action, t.missingDiff])).toEqual([
      ['edit', 'edited', false],
      ['read', 'read', false],
      ['overwrite', 'edited', true],
    ]);
    expect(changeRows(edit.turns[0].file.sources[0])?.map(row => row.text)).toEqual(['old', 'new']);
    expect(edit.turns[1].file.sources).toEqual([]);
    expect(edit.turns[2].file.sources).toEqual([]);
    expect(
      sessions.find(row => row.session.filename === 'reader.jsonl')?.turns[0].file.action
    ).toBe('read');
  });

  it('refreshes appended turns and drops removed transcripts', async () => {
    const file = join(transcripts, 'activity.jsonl');
    await writeFile(file, tool('first', 'Read', { file_path: 'demo.ts' }, {}));
    const read = () => readProjectFileHistory(dir, root, 'demo.ts');
    expect((await read()).sessions[0].turns.map(turn => turn.messageUuid)).toEqual(['first']);
    await appendFile(file, tool('second', 'Read', { file_path: 'demo.ts' }, {}));
    expect((await read()).sessions[0].turns.map(turn => turn.messageUuid)).toEqual([
      'first',
      'second',
    ]);
    await rm(file);
    expect((await read()).sessions).toEqual([]);
    await expect(readProjectFileHistory(dir, root, '../demo.ts')).rejects.toThrow('outside');
  });

  it('uses the shell hunks for a deleted file and reports a capped diff as unavailable', async () => {
    await writeFile(
      join(transcripts, 'bash.jsonl'),
      tool(
        'shell',
        'Bash',
        { command: 'synthetic change' },
        {
          detail: {
            bashEditDiff: {
              changedFiles: [`${root}/demo.ts`, `${root}/capped.ts`],
              moreFiles: 1,
              files: [
                {
                  filePath: `${root}/demo.ts`,
                  deleted: true,
                  hunks: [{ oldStart: 1, oldLines: 1, newStart: 0, newLines: 0, lines: ['-old'] }],
                },
              ],
            },
          },
        }
      )
    );
    const first = await readProjectFileHistory(dir, root, 'demo.ts');
    const changed = first.sessions[0].turns[0];
    expect(changed.file.action).toBe('deleted');
    expect(changeRows(changed.file.sources[0])?.map(row => row.text)).toEqual(['old']);
    const second = await readProjectFileHistory(dir, root, 'capped.ts');
    expect(second.sessions[0].turns[0].missingDiff).toBe(true);
  });
});
