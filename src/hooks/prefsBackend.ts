// Bridges the localStorage-backed UI-state hooks (pinned projects/sessions,
// session tags) to the on-disk store in ~/.claudelens/preferences.json.
//
// localStorage stays the synchronous in-memory cache the hooks read from; disk
// is the durable source of truth. Every write is mirrored to disk, and on
// startup `hydratePrefs()` loads disk into localStorage. Under the packaged
// `file://` origin Chromium doesn't persist localStorage reliably, which made
// pins/tags "reset" on reinstall — disk persistence fixes that.

// localStorage key → the custom event each hook dispatches so same-window
// listeners re-read after an external (hydration) write.
const KEY_EVENTS: Record<string, string> = {
  'cl-pinned-projects': 'cl-pinned-projects-changed',
  'cl-pinned-sessions': 'cl-pinned-sessions-changed',
  'cl-session-tags': 'cl-session-tags-changed',
  'cl-memory-tags': 'cl-memory-tags-changed',
  'cl-theme': 'cl-theme-changed',
  'cl-highlights': 'cl-highlights-changed',
  'cl-rail-collapsed': 'cl-rail-collapsed-changed',
  'cl-project-descriptions': 'cl-project-descriptions-changed',
};

function hasBackend(): boolean {
  return typeof window !== 'undefined' && !!window.electronAPI?.prefs;
}

const SAVE_ERROR_EVENT = 'cl-prefs-save-error';
const writeVersions = new Map<string, number>();

export function onPrefsSaveError(listener: (detail: string) => void): () => void {
  const handleError = (event: Event) => listener((event as CustomEvent<string>).detail);
  window.addEventListener(SAVE_ERROR_EVENT, handleError);
  return () => window.removeEventListener(SAVE_ERROR_EVENT, handleError);
}

// Mirror the value to disk without blocking the local preference update.
export function persistToDisk(key: string, value: unknown): void {
  if (!hasBackend()) return;
  writeVersions.set(key, (writeVersions.get(key) ?? 0) + 1);
  const reportError = (detail: string) => {
    window.dispatchEvent(new CustomEvent(SAVE_ERROR_EVENT, { detail }));
  };
  window.electronAPI.prefs.set(key, value).then(
    ({ error }) => {
      if (error) reportError(error);
    },
    () => reportError('The preference store is unavailable.')
  );
}

// Load on-disk prefs into localStorage once at startup. For each known key:
// - disk has a value  → disk wins; hydrate localStorage and notify the hooks
// - disk is empty      → migrate any pre-existing localStorage value to disk
//   (preserves pins/tags created by older, localStorage-only builds)
export async function hydratePrefs(): Promise<void> {
  if (!hasBackend() || typeof localStorage === 'undefined') return;
  const versionsAtStart = new Map(writeVersions);
  let disk: Record<string, unknown>;
  try {
    const res = await window.electronAPI.prefs.getAll();
    if (res.error || !res.data) return;
    disk = res.data;
  } catch {
    return;
  }

  for (const [key, event] of Object.entries(KEY_EVENTS)) {
    // An in-flight read can return a snapshot taken before an explicit edit.
    if (writeVersions.get(key) !== versionsAtStart.get(key)) continue;
    const diskVal = disk[key];
    if (diskVal !== undefined && diskVal !== null) {
      try {
        localStorage.setItem(key, JSON.stringify(diskVal));
        window.dispatchEvent(new CustomEvent(event));
      } catch {
        /* ignore */
      }
    } else {
      const local = localStorage.getItem(key);
      if (local) {
        try {
          persistToDisk(key, JSON.parse(local));
        } catch {
          /* ignore */
        }
      }
    }
  }
}
