import type { ChatMessage, SessionSummary } from '../../../hooks/useIPC';
import {
  buildProcessedMessages,
  confirmedMemoryChanges,
  touchedFiles,
  writeAction,
  type TouchedFile,
} from '../chat/utils';
import { changeRows } from '../chat/file-view';

export type MemoryHistoryTarget =
  { path: string } | { userMemory: { hash: string; filename: string } };

export type MemoryHistoryEntry = {
  session: SessionSummary;
  messageUuid: string;
  path: string;
  timestamp: string;
  diff: TouchedFile | null;
};

function matchesTarget(path: string, target: MemoryHistoryTarget): boolean {
  const normalized = path.replace(/\\/g, '/');
  if ('path' in target) return normalized === target.path.replace(/\\/g, '/');

  const match = normalized.match(/\/\.claude\/projects\/([^/]+)\/memory\/(.+)$/);
  const filename = target.userMemory.filename.replace(/\\/g, '/').replace(/^\.\//, '');
  return match?.[1] === target.userMemory.hash && match[2] === filename;
}

export function collectMemoryFileChanges(
  messages: ChatMessage[],
  target: MemoryHistoryTarget,
  session: SessionSummary
): MemoryHistoryEntry[] {
  return buildProcessedMessages(messages).flatMap(({ msg, toolGroups }) => {
    const changes = confirmedMemoryChanges(toolGroups).filter(change =>
      matchesTarget(change.path, target)
    );
    return changes.map(change => {
      const file = touchedFiles(change.items).find(file => file.path === change.path);
      const sources = file?.sources.filter(source => {
        // A Write without a patch has only new content. It represents a diff
        // from an empty file only when the tool confirmed that it created one.
        if (
          source.kind === 'tool' &&
          source.group.use.name === 'Write' &&
          !source.group.result?.patch?.length
        ) {
          const created = writeAction(source.group.result?.content) === 'new';
          if (!created) return false;
        }
        return changeRows(source)?.some(row => row.kind !== 'ctx');
      });
      return {
        session,
        messageUuid: msg.uuid,
        path: change.path,
        timestamp: msg.timestamp || session.date,
        diff: file && sources?.length ? { ...file, sources } : null,
      };
    });
  });
}
