// @vitest-environment jsdom

import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { useTheme } from '../src/hooks/useTheme';
import { fail, ok } from './helpers/fake-electron-api';

vi.mock('../src/hooks/useIPC', () => ({ useDataChangedRefetch: () => {} }));
vi.mock('../src/components/UpdateBanner', () => ({ UpdateBanner: () => null }));
vi.mock('../src/components/WhatsNewDialog', () => ({ WhatsNewDialog: () => null }));
vi.mock('../src/tabs/ProjectOverview', () => ({
  default: function ThemeControl() {
    const { setPreference } = useTheme();
    return <button onClick={() => setPreference('dark')}>Dark theme</button>;
  },
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it.each(['refused', 'rejected'])('shows a dismissible warning when a write is %s', async mode => {
  const reason = 'Could not read preferences.json. Your preferences were not changed.';
  const set = vi.fn(async (_key: string, value: unknown) => {
    if (value !== 'dark') return ok(true);
    if (mode === 'rejected') throw new Error('IPC disconnected');
    return fail(reason);
  });
  vi.stubGlobal('electronAPI', { prefs: { getAll: async () => ok({}), set } });
  render(
    <StrictMode>
      <App />
    </StrictMode>
  );

  fireEvent.click(screen.getByRole('button', { name: 'Dark theme' }));

  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('Could not save your preferences.');
  if (mode === 'refused') expect(alert.textContent).toContain(reason);
  expect(localStorage.getItem('cl-theme')).toBe('"dark"');

  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('preserves a theme changed while startup is still reading preferences', async () => {
  type Snapshot = ReturnType<typeof ok<Record<string, unknown>>>;
  let reply!: (result: Snapshot) => void;
  const snapshot = new Promise<Snapshot>(resolve => {
    reply = resolve;
  });
  const set = vi.fn(async () => ok(true));
  vi.stubGlobal('electronAPI', { prefs: { getAll: () => snapshot, set } });
  localStorage.setItem('cl-theme', '"light"');
  render(
    <StrictMode>
      <App />
    </StrictMode>
  );

  fireEvent.click(screen.getByRole('button', { name: 'Dark theme' }));
  await act(async () => {
    reply(ok({ 'cl-theme': 'light', 'cl-pinned-projects': ['example'] }));
  });

  expect(localStorage.getItem('cl-theme')).toBe('"dark"');
  expect(document.documentElement.dataset.theme).toBe('dark');
  expect(localStorage.getItem('cl-pinned-projects')).toBe('["example"]');
  expect(set.mock.calls).toEqual([['cl-theme', 'dark']]);
});

it('loads the theme from disk without saving the cached startup theme', async () => {
  const set = vi.fn(async () => ok(true));
  vi.stubGlobal('electronAPI', { prefs: { getAll: async () => ok({ 'cl-theme': 'dark' }), set } });
  localStorage.setItem('cl-theme', 'light');
  await act(async () => {
    render(
      <StrictMode>
        <App />
      </StrictMode>
    );
  });

  expect(localStorage.getItem('cl-theme')).toBe('"dark"');
  expect(document.documentElement.dataset.theme).toBe('dark');
  expect(set).not.toHaveBeenCalled();
});
