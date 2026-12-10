import { changeRows } from './file-view';
import { previewLine } from './message-line';
import { parseMemoryFrontmatter } from './utils';
import type { MemoryTouch, ToolGroup } from './utils';

const LABEL = {
  new: 'Memory saved',
  revised: 'Memory updated',
  wrote: 'Memory written',
  read: 'Memory read',
};

function changePreview(touch: MemoryTouch, group: ToolGroup) {
  const { name, input } = group.use;
  if (name === 'Write' && !group.result?.patch?.length && typeof input.content === 'string') {
    const body = parseMemoryFrontmatter(input.content)?.body ?? input.content;
    return { before: '', after: previewLine(body) };
  }
  const rows =
    name === 'Bash'
      ? changeRows({
          kind: 'bash',
          group,
          file:
            group.result?.bashEditDiff?.files.find(file => file.filePath === touch.path) ?? null,
        })
      : changeRows({ kind: 'tool', group });
  // Preview the first changed block. Lines from later hunks may be unrelated.
  let before = '';
  let after = '';
  for (const row of rows ?? []) {
    if ((row.gap || row.kind === 'ctx') && (before || after)) break;
    if (row.kind === 'del' && !before) before = row.text.trim();
    if (row.kind === 'add' && !after) after = row.text.trim();
    if (before && after) break;
  }
  return { before, after };
}

export function MemoryChangesCard({
  changes,
  onOpenTool,
}: {
  changes: MemoryTouch[];
  onOpenTool: (group: ToolGroup) => void;
}) {
  const entries = changes.map(touch => {
    const group = touch.items[touch.items.length - 1];
    const { before, after } = changePreview(touch, group);
    return (
      <div key={touch.path} className="cl-memory-change-entry">
        <div className="cl-memory-change-heading">
          <span className="cl-memory-change-label">{LABEL[touch.action]}</span>
          <strong>{touch.title}</strong>
        </div>
        {(before || after) && (
          <div className="cl-memory-change-preview">
            {before && <del aria-label={`Removed: ${before}`}>{before}</del>}
            {before && after && <span aria-hidden>→</span>}
            {after && <ins aria-label={`Saved: ${after}`}>{after}</ins>}
          </div>
        )}
        <button type="button" onClick={() => onOpenTool(group)}>
          {touch.items.length === 1 ? 'View change' : 'View latest change'}
        </button>
      </div>
    );
  });

  return changes.length === 1 ? (
    <aside className="cl-memory-change">{entries}</aside>
  ) : (
    <details className="cl-memory-change">
      <summary>{changes.length} memories changed</summary>
      {entries}
    </details>
  );
}
