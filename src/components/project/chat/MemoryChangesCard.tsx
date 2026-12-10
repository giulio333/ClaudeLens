import { BrainIcon } from '../shared/BrainIcon';
import type { MemoryTouch, ToolGroup } from './utils';

const LABEL = {
  new: 'Memory saved',
  revised: 'Memory updated',
  wrote: 'Memory written',
  read: 'Memory read',
};

function MemoryChangeIcon() {
  return (
    <span className="cl-memory-icon">
      <BrainIcon />
    </span>
  );
}

function Chevron() {
  return (
    <svg aria-hidden className="cl-memory-change-chevron" viewBox="0 0 16 16" fill="none">
      <path
        d="m6 4 4 4-4 4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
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
    return (
      <button
        key={touch.path}
        className="cl-memory-change-entry"
        type="button"
        onClick={() => onOpenTool({ ...group, memoryChangePath: touch.path })}
      >
        <MemoryChangeIcon />
        <span className="cl-memory-change-copy">
          <strong>{touch.title}</strong>
          <span className="cl-memory-change-label">{LABEL[touch.action]}</span>
        </span>
        <span className="cl-memory-change-action">
          {touch.items.length === 1 ? 'View change' : 'View latest change'}
          <Chevron />
        </span>
      </button>
    );
  });

  return changes.length === 1 ? (
    <div className="cl-memory-change">{entries}</div>
  ) : (
    <details className="cl-memory-change">
      <summary>
        <MemoryChangeIcon />
        <strong>{changes.length} memories changed</strong>
        <Chevron />
      </summary>
      {entries}
    </details>
  );
}
