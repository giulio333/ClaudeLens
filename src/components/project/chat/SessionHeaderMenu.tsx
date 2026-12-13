import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { usePinnedSessions } from '../../../hooks/usePinnedSessions';
import { useSessionTags } from '../../../hooks/useSessionTags';
import { PinIcon } from '../shared/SearchPopover';
import { ManagedTagChip } from '../sessions/ManagedTagChip';
import { TagGlyph } from '../sessions/SessionRowMenu';
import { TagPicker } from '../sessions/TagPicker';

export function SessionHeaderMenu({
  projectHash,
  filename,
}: {
  projectHash: string;
  filename: string;
}) {
  const { tags, tagsForSession, toggleTagOnSession, removeTagFromSession, renameTag, deleteTag } =
    useSessionTags(projectHash);
  const sessionTags = tagsForSession(filename);
  const { isPinned, togglePin } = usePinnedSessions();
  const pinned = isPinned(projectHash, filename);
  const [open, setOpen] = useState(false);
  const [pickerAnchor, setPickerAnchor] = useState<DOMRect | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const firstActionRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useLayoutEffect(() => {
    if (open) firstActionRef.current?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function dismissOutside(event: MouseEvent) {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    }
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    }
    document.addEventListener('mousedown', dismissOutside);
    document.addEventListener('keydown', dismissOnEscape);
    return () => {
      document.removeEventListener('mousedown', dismissOutside);
      document.removeEventListener('keydown', dismissOnEscape);
    };
  }, [open]);

  return (
    <div
      ref={rootRef}
      className="relative"
      onBlur={event => {
        const next = event.relatedTarget;
        // The tag action menu is a portal owned by a chip inside this panel.
        if (
          next instanceof Element &&
          !rootRef.current?.contains(next) &&
          !next.closest('#cl-tag-menu-root')
        ) {
          setOpen(false);
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="cl-session-header-trigger"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(value => !value)}
      >
        Session
        <span className="cl-session-header-chevron" aria-hidden />
      </button>
      {open && (
        <div
          id={panelId}
          className="cl-menu cl-session-header-menu"
          role="group"
          aria-label="Session actions"
        >
          <button
            ref={firstActionRef}
            type="button"
            className="cl-menu-item"
            onClick={() => {
              const anchor = triggerRef.current?.getBoundingClientRect();
              if (!anchor) return;
              setOpen(false);
              setPickerAnchor(anchor);
            }}
          >
            <span className="ic">
              <TagGlyph />
            </span>
            Add tag…
          </button>
          <button
            type="button"
            className="cl-menu-item"
            onClick={() => {
              togglePin(projectHash, filename);
              setOpen(false);
              triggerRef.current?.focus();
            }}
          >
            <span className="ic">
              <PinIcon filled={pinned} />
            </span>
            {pinned ? 'Unpin session' : 'Pin session'}
          </button>
          {sessionTags.length > 0 && (
            <div className="cl-session-header-tags" role="group" aria-label="Assigned tags">
              {sessionTags.map(name => (
                <ManagedTagChip
                  key={name}
                  name={name}
                  onRemoveFromItem={() => removeTagFromSession(filename, name)}
                  removeLabel="Remove from this session"
                  onRename={renameTag}
                  onDelete={() => deleteTag(name)}
                />
              ))}
            </div>
          )}
        </div>
      )}
      {pickerAnchor && (
        <TagPicker
          anchorRect={pickerAnchor}
          allTags={tags}
          selected={sessionTags}
          onToggle={name => toggleTagOnSession(filename, name)}
          onClose={() => {
            setPickerAnchor(null);
            triggerRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}
