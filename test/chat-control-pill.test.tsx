// @vitest-environment jsdom

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { StrictMode, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ChatControlPill } from '../src/components/project/chat/ChatControlPill';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Harness() {
  const [query, setQuery] = useState('');
  const [density, setDensity] = useState<'minimal' | 'all'>('minimal');
  const [diffsOpen, setDiffsOpen] = useState(false);
  return (
    <ChatControlPill
      showTranscriptControls
      density={density}
      setDensity={setDensity}
      diffsOpen={diffsOpen}
      onToggleDiffs={() => setDiffsOpen(open => !open)}
      canExport
      exporting={null}
      exportPreset="message"
      exportMessage={null}
      exportError={null}
      onOpenSheet={() => {}}
      openExportRef={{ current: null }}
      selectionMode={false}
      selectedCount={0}
      onToggleSelectionMode={() => {}}
      onClearSelection={() => {}}
      onExportPreset={() => {}}
      onExport={() => {}}
      modelRuns={[{ key: 't1', turnN: 1, model: 'claude-opus-5-5', effort: 'xhigh', turns: 3 }]}
      onLocateModel={() => {}}
      vitals={{ ctx: null, session: null }}
      find={{ query, setQuery, hits: 0, position: 0, onStep: () => {} }}
    />
  );
}

function mount() {
  const view = render(
    <StrictMode>
      <Harness />
    </StrictMode>
  );
  const pill = view.container.querySelector('.cl-pill') as HTMLElement;
  return { view, pill };
}

describe('ChatControlPill', () => {
  it('keeps context, spend and search available at rest', () => {
    const { pill } = mount();
    expect(pill.hasAttribute('data-folded')).toBe(false);
    expect(within(pill).getByLabelText('Context window detail')).toBeTruthy();
    expect(within(pill).getByLabelText('Session spend detail')).toBeTruthy();
    expect(within(pill).getByRole('button', { name: 'Find in transcript' })).toBeTruthy();
    expect(within(pill).queryByRole('button', { name: 'Full' })).toBeNull();
  });

  it('opens View, keeps both settings, and dismisses on Escape or an outside click', () => {
    mount();
    const view = screen.getByRole('button', { name: 'View' });
    fireEvent.click(view);

    const settings = screen.getByRole('group', { name: 'View options' });
    const min = within(settings).getByRole<HTMLInputElement>('radio', { name: 'Min' });
    const full = within(settings).getByRole<HTMLInputElement>('radio', { name: 'Full' });
    const diffs = within(settings).getByRole<HTMLInputElement>('checkbox', {
      name: 'Show file diffs',
    });
    expect(document.activeElement).toBe(min);
    expect(min.checked).toBe(true);
    fireEvent.click(full);
    fireEvent.click(diffs);
    expect(full.checked).toBe(true);
    expect(diffs.checked).toBe(true);
    fireEvent.keyDown(diffs, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'View options' })).toBeNull();
    expect(document.activeElement).toBe(view);

    fireEvent.click(view);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Full' }).checked).toBe(true);
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'Show file diffs' }).checked
    ).toBe(true);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('group', { name: 'View options' })).toBeNull();
  });

  it('keeps model and effort visible, with the effort as ticks', () => {
    const { pill } = mount();
    expect(pill.querySelector('.cl-pill-model-name')?.textContent).toBe('Opus 5.5');
    expect(pill.querySelector('.cl-pill-model-effort')?.textContent).toBe('xhigh');
    expect(pill.querySelectorAll('.cl-pill-ticks i[data-on]')).toHaveLength(4);
  });

  it('opens the context readout on hover only after the pointer has rested', () => {
    const { view, pill } = mount();
    const ctx = pill.querySelector('.cl-pill-ctx') as HTMLElement;
    fireEvent.mouseEnter(pill);
    fireEvent.mouseEnter(ctx);
    act(() => vi.advanceTimersByTime(300));
    expect(view.container.querySelector('.cl-vitals-pop--up')).toBeNull();
    act(() => vi.advanceTimersByTime(400));
    expect(view.container.querySelector('.cl-vitals-pop--up')).not.toBeNull();
  });

  it('drops a pending readout when the pointer moves on', () => {
    const { view, pill } = mount();
    const ctx = pill.querySelector('.cl-pill-ctx') as HTMLElement;
    fireEvent.mouseEnter(ctx);
    act(() => vi.advanceTimersByTime(300));
    fireEvent.mouseLeave(ctx);
    act(() => vi.advanceTimersByTime(1000));
    expect(view.container.querySelector('.cl-vitals-pop--up')).toBeNull();
  });

  it('keeps a find query available when the focus moves elsewhere', () => {
    const { pill } = mount();
    fireEvent.mouseEnter(pill);
    fireEvent.click(pill.querySelector('[aria-label="Find in transcript"]') as HTMLElement);
    act(() => vi.runOnlyPendingTimers());
    const input = pill.querySelector('input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'parser' } });
    act(() => input.blur());
    fireEvent.mouseLeave(pill);
    act(() => vi.advanceTimersByTime(1000));
    expect(pill.querySelector('input')?.value).toBe('parser');
  });
});
