import { useContext, useState } from 'react';
import { useMemoryFileHistory } from '../../../hooks/useIPC';
import { FileChangeDiffs } from '../chat/FileChangesStrip';
import { sessionTitle } from '../utils';
import type { MemoryHistoryEntry, MemoryHistoryTarget } from './memory-history';
import { formatDate } from './utils';

import { OpenFileHistoryTurn } from '../files/file-history-navigation';

export function MemoryFileHistory({
  hash,
  target,
  beforeOpenTurn,
}: {
  hash: string;
  target: MemoryHistoryTarget;
  beforeOpenTurn?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details className="cl-memory-history" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>History</summary>
      {open && <MemoryHistoryResults hash={hash} target={target} beforeOpenTurn={beforeOpenTurn} />}
    </details>
  );
}

function MemoryHistoryResults({
  hash,
  target,
  beforeOpenTurn,
}: Parameters<typeof MemoryFileHistory>[0]) {
  const openTurn = useContext(OpenFileHistoryTurn);
  const history = useMemoryFileHistory(hash, target);
  const entries = history.data?.entries ?? [];
  const unreadable = history.data?.unreadable ?? 0;

  return (
    <div className="cl-memory-history-content" aria-busy={history.isFetching}>
      {history.isFetching && !history.data && <p role="status">Looking for recorded changes…</p>}
      {history.isError && <p role="alert">Could not load memory history.</p>}
      {unreadable > 0 && <p role="status">Some sessions could not be read.</p>}
      {history.data && !entries.length && <p>No confirmed changes found.</p>}
      {entries.length > 0 && (
        <ol>
          {entries.map(entry => (
            <li key={`${entry.session.filename}:${entry.messageUuid}:${entry.path}`}>
              <div className="cl-memory-history-entry">
                <div>
                  <strong>{sessionTitle(entry.session)}</strong>
                  <time dateTime={entry.timestamp}>{formatDate(entry.timestamp)}</time>
                </div>
                {openTurn && (
                  <button
                    type="button"
                    className="cl-mem-origin-link"
                    onClick={() => {
                      beforeOpenTurn?.();
                      openTurn(hash, entry.session, entry.messageUuid);
                    }}
                  >
                    Open transcript
                  </button>
                )}
              </div>
              <HistoryDiff diff={entry.diff} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function HistoryDiff({ diff }: { diff: MemoryHistoryEntry['diff'] }) {
  const [expanded, setExpanded] = useState(false);
  if (!diff) return <p>No diff was recorded.</p>;
  return (
    <details onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>Diff</summary>
      {expanded && <FileChangeDiffs file={diff} clamp={false} />}
    </details>
  );
}
