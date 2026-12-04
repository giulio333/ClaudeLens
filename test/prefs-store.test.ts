import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { claudelensDir } from '../electron/modules/claudelens-dir';
import { readPrefs, setPref } from '../electron/modules/prefs-store';

vi.mock('../electron/modules/claudelens-dir', () => ({ claudelensDir: vi.fn() }));

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cl-prefs-test-'));
  file = join(dir, 'preferences.json');
  vi.mocked(claudelensDir).mockReturnValue(dir);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('creates missing preferences and preserves other keys on update', () => {
  setPref('cl-theme', 'light');
  setPref('cl-pinned-projects', ['demo']);
  setPref('cl-theme', 'dark');
  expect(readPrefs()).toEqual({ 'cl-theme': 'dark', 'cl-pinned-projects': ['demo'] });
});

it.each(['{"cl-pinned-projects":["demo"],', '[]'])(
  'leaves invalid preferences byte-for-byte intact when saving (%s)',
  original => {
    writeFileSync(file, original);
    expect(readPrefs()).toEqual({});
    expect(() => setPref('cl-theme', 'dark')).toThrow('Could not read preferences.json');
    expect(readFileSync(file, 'utf-8')).toBe(original);
  }
);
