import { useContext, useMemo, useState } from 'react';
import { useProjectFileHistory } from '../../../hooks/useIPC';
import type {
  FileHistorySession,
  FileHistoryTurn,
} from '../../../../electron/modules/file-history';
import { FileChangeDiffs } from '../chat/FileChangesStrip';
import { TOOL_TINT } from '../chat/utils';
import { fmtCost, fmtModel, sessionTitle } from '../utils';
import { OpenFileHistoryTurn } from './file-history-navigation';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const MONDAY = Date.UTC(1970, 0, 5);
const WEEKS = 12;
const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium' });

function timeOf(turn: FileHistoryTurn, session: FileHistorySession['session']): number {
  return Date.parse(turn.timestamp || session.date) || 0;
}

function formatDate(time: number): string {
  return time ? dateFormat.format(time) : 'Unknown';
}

function historyStats(rows: FileHistorySession[]) {
  let first = Infinity;
  let last = 0;
  let edited = 0;
  const counts = new Map<number, number>();
  for (const { session, turns } of rows) {
    if (turns.some(turn => turn.file.action !== 'read')) edited++;
    for (const turn of turns) {
      const time = timeOf(turn, session);
      if (!time) continue;
      first = Math.min(first, time);
      last = Math.max(last, time);
      const week = Math.floor((time - MONDAY) / WEEK_MS);
      counts.set(week, (counts.get(week) ?? 0) + 1);
    }
  }
  const lastWeek = Math.floor((last - MONDAY) / WEEK_MS);
  const bins = Array.from({ length: WEEKS }, (_, i) => {
    const week = lastWeek - WEEKS + i + 1;
    return { start: MONDAY + week * WEEK_MS, count: counts.get(week) ?? 0 };
  });
  return { first: Number.isFinite(first) ? first : 0, last, edited, bins };
}

export function ProjectFileHistory({
  hash,
  rel,
  beforeOpenTurn,
}: {
  hash: string;
  rel: string;
  beforeOpenTurn?: () => void;
}) {
  const history = useProjectFileHistory(hash, rel);
  const openTurn = useContext(OpenFileHistoryTurn);
  const rows = useMemo(
    () =>
      (history.data?.sessions ?? [])
        .map(row => ({
          ...row,
          turns: [...row.turns].sort((a, b) => timeOf(b, row.session) - timeOf(a, row.session)),
        }))
        .sort((a, b) => timeOf(b.turns[0], b.session) - timeOf(a.turns[0], a.session)),
    [history.data]
  );
  const { first, last, edited, bins } = useMemo(() => historyStats(rows), [rows]);
  const peak = Math.max(1, ...bins.map(bin => bin.count));
  return (
    <section
      className="cl-project-file-history"
      aria-label="File history"
      aria-busy={history.isFetching}
    >
      {history.isPending && <p role="status">Indexing session activity…</p>}
      {history.isError && <p role="alert">Could not load file history.</p>}
      {!!history.data?.unreadable && <p role="status">Some transcripts could not be read.</p>}
      {history.data && !rows.length && <p>No recorded reads or edits.</p>}
      {rows.length > 0 && (
        <>
          <dl className="cl-file-history-stats">
            <div>
              <dt>Sessions</dt>
              <dd>{rows.length}</dd>
            </div>
            <div>
              <dt>Edited</dt>
              <dd>{edited}</dd>
            </div>
            <div>
              <dt>Read only</dt>
              <dd>{rows.length - edited}</dd>
            </div>
            <div>
              <dt>First touch</dt>
              <dd>{formatDate(first)}</dd>
            </div>
            <div>
              <dt>Last touch</dt>
              <dd>{formatDate(last)}</dd>
            </div>
          </dl>
          {last > 0 && (
            <figure className="cl-file-history-density">
              <figcaption>Recorded touches by week</figcaption>
              <ol>
                {bins.map(bin => (
                  <li
                    key={bin.start}
                    title={`Week of ${formatDate(bin.start)} · ${bin.count} touches`}
                    aria-label={`Week of ${formatDate(bin.start)}: ${bin.count} touches`}
                  >
                    <span style={{ height: `${Math.max(4, (100 * bin.count) / peak)}%` }} />
                  </li>
                ))}
              </ol>
            </figure>
          )}
          <ol className="cl-file-history-timeline">
            {rows.map(row => (
              <FileHistoryRow
                key={row.session.filename}
                row={row}
                onOpenTurn={
                  openTurn
                    ? uuid => {
                        beforeOpenTurn?.();
                        openTurn(hash, row.session, uuid, rel);
                      }
                    : undefined
                }
              />
            ))}
          </ol>
        </>
      )}
    </section>
  );
}

function FileHistoryRow({
  row,
  onOpenTurn,
}: {
  row: FileHistorySession;
  onOpenTurn?: (uuid: string) => void;
}) {
  const { session, turns, otherFiles } = row;
  const [expanded, setExpanded] = useState(false);
  const edits = turns.filter(turn => turn.file.action !== 'read');
  const latest = edits[0] ?? turns[0];
  return (
    <li>
      <div className="cl-file-history-session">
        <span
          className="cl-file-history-badge"
          style={{ color: TOOL_TINT[edits.length ? 'Edit' : 'Read'] }}
        >
          {edits.length ? 'Edit' : 'Read'}
        </span>
        <div>
          <strong>{sessionTitle(session)}</strong>
          <div className="cl-file-history-meta">
            {[
              formatDate(timeOf(turns[0], session)),
              session.model && fmtModel(session.model),
              fmtCost(session.estimatedCost),
              `${otherFiles} other project ${otherFiles === 1 ? 'file' : 'files'}`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
        </div>
        {onOpenTurn && (
          <button
            type="button"
            className="cl-file-change-open"
            onClick={() => onOpenTurn(latest.messageUuid)}
          >
            Open transcript
          </button>
        )}
      </div>
      {edits.length > 0 && (
        <details onToggle={event => setExpanded(event.currentTarget.open)}>
          <summary>{edits.length === 1 ? 'Diff' : `Diffs (${edits.length})`}</summary>
          {expanded &&
            [...edits].reverse().map(turn => (
              <div className="cl-file-history-diff" key={turn.messageUuid}>
                {edits.length > 1 && onOpenTurn && (
                  <button
                    type="button"
                    className="cl-file-change-open"
                    onClick={() => onOpenTurn(turn.messageUuid)}
                  >
                    Open change in transcript
                  </button>
                )}
                {turn.file.sources.length > 0 && <FileChangeDiffs file={turn.file} />}
                {turn.missingDiff && (
                  <p>
                    {turn.file.sources.length
                      ? 'Some diffs were unavailable.'
                      : 'No diff was recorded.'}
                  </p>
                )}
              </div>
            ))}
        </details>
      )}
    </li>
  );
}
