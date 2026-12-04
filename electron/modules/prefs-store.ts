// Persistent ClaudeLens UI preferences (pinned projects/sessions, session tags).
//
// These are *ClaudeLens* state, not Claude data, so they live in a dedicated
// `~/.claudelens/` directory — deliberately separate from `~/.claude/`. They
// used to be kept in the renderer's `localStorage`, but under the packaged
// `file://` origin Chromium does not persist `localStorage` reliably, so the
// data appeared to reset on reinstall. Storing it on disk via this module makes
// it survive app updates and reinstalls.

import { join } from 'path';
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'fs';
import { claudelensDir } from './claudelens-dir';

// Resolved per call: a dev build points the directory elsewhere at startup.
const prefsFile = () => join(claudelensDir(), 'preferences.json');

// Only ClaudeLens-namespaced keys are accepted, so the renderer can't bloat the
// file with arbitrary content.
const KEY_RE = /^cl-[a-z0-9-]+$/;

export type Prefs = Record<string, unknown>;

function loadPrefs(): Prefs {
  let text: string;
  try {
    text = readFileSync(prefsFile(), 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Expected a JSON object in preferences.json.');
  }
  return parsed;
}

export function readPrefs(): Prefs {
  try {
    return loadPrefs();
  } catch {
    return {};
  }
}

export function setPref(key: string, value: unknown): void {
  if (typeof key !== 'string' || !KEY_RE.test(key)) {
    throw new Error(`Invalid preference key: ${JSON.stringify(key)}`);
  }
  let current: Prefs;
  try {
    current = loadPrefs();
  } catch (cause) {
    throw new Error('Could not read preferences.json. Your preferences were not changed.', {
      cause,
    });
  }
  current[key] = value;
  mkdirSync(claudelensDir(), { recursive: true });
  // Atomic write: serialize to a temp file in the same dir, then rename, so a
  // crash mid-write can't leave a truncated/corrupt preferences.json.
  const tmp = `${prefsFile()}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(current, null, 2), 'utf-8');
  renameSync(tmp, prefsFile());
}
