// @vitest-environment jsdom

import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
