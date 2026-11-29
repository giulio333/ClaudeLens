import type { RefObject } from 'react';

export function WindowLights({
  onMinimize,
  onExpand,
  onClose,
}: {
  onMinimize?: () => void;
  onExpand?: () => void;
  onClose?: () => void;
}) {
  const lights = [
    { color: 'r', label: 'Close fullscreen', action: onClose, glyph: '×' },
    { color: 'y', label: 'Minimize window', action: onMinimize, glyph: '−' },
    {
      color: 'g',
      label: onClose ? 'Exit fullscreen' : 'Open fullscreen',
      action: onClose ?? onExpand,
      glyph: '↗',
    },
  ];
  return (
    <span className="cl-term-lights">
      {lights.map(({ color, label, action, glyph }) =>
        action ? (
          <button
            key={color}
            type="button"
            className={color}
            title={label}
            aria-label={label}
            onClick={action}
          >
            <span aria-hidden>{glyph}</span>
          </button>
        ) : (
          <i key={color} className={color} aria-hidden />
        )
      )}
    </span>
  );
}

export function MinimizedToolWindow({
  kind,
  title,
  state,
  onRestore,
  windowRef,
}: {
  kind: string;
  title: string;
  state: 'ok' | 'error' | 'pending';
  onRestore: () => void;
  windowRef: RefObject<HTMLDivElement | null>;
}) {
  const status = state === 'ok' ? 'Completed' : state === 'error' ? 'Error' : 'Pending';
  return (
    <div ref={windowRef} className={`cl-term is-minimized${state === 'error' ? ' is-error' : ''}`}>
      <button
        type="button"
        className="cl-term-bar cl-term-restore"
        aria-label={`Restore ${title} — ${status}`}
        aria-expanded={false}
        onClick={onRestore}
      >
        <span className="cl-term-kind">{kind}</span>
        <b className="cl-term-restore-title">{title}</b>
        <span className={`cl-term-state is-${state}`}>
          <span aria-hidden>{state === 'ok' ? '✓' : state === 'error' ? '✕' : '·'}</span>
          {status}
        </span>
        <span aria-hidden>↗</span>
      </button>
    </div>
  );
}
