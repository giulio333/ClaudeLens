import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DotsGlyph } from './icons';

export function MessageActionsMenu({ onExport }: { onExport: () => void }) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const actionRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (!open || !trigger || !menu) return;
    const anchor = trigger.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = menu;
    const left = Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8));
    const below = anchor.bottom + 6;
    const top =
      below + height > window.innerHeight - 8 ? Math.max(8, anchor.top - height - 6) : below;
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    actionRef.current?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function dismiss() {
      setOpen(false);
    }
    function dismissOutside(event: PointerEvent) {
      if (!(event.target instanceof Node)) return;
      if (triggerRef.current?.contains(event.target) || menuRef.current?.contains(event.target))
        return;
      dismiss();
    }
    // The trigger can move or unmount when the virtualized transcript scrolls.
    document.addEventListener('pointerdown', dismissOutside);
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [open]);

  function closeAndRestoreFocus() {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }

  return (
    <div
      className="cl-turn-actions"
      onBlur={event => {
        const next = event.relatedTarget;
        if (
          next !== triggerRef.current &&
          !(next instanceof Node && menuRef.current?.contains(next))
        ) {
          setOpen(false);
        }
      }}
      onKeyDown={event => {
        if (!open || event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        closeAndRestoreFocus();
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="cl-turn-menu-trigger"
        aria-label="Message actions"
        title="Message actions"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen(current => !current)}
      >
        <DotsGlyph />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            className="cl-menu cl-turn-menu"
            role="group"
            aria-label="Message actions"
          >
            <button
              ref={actionRef}
              type="button"
              className="cl-menu-item"
              onClick={() => {
                closeAndRestoreFocus();
                onExport();
              }}
            >
              Export this message
            </button>
          </div>,
          document.body
        )}
    </div>
  );
}
