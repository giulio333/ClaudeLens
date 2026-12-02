// @vitest-environment jsdom

import { StrictMode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import {
  CommandBlock,
  CommandSheet,
  TerminalPage,
} from '../src/components/project/chat/CommandBlock';
import { FileSheet, FileToolPage } from '../src/components/project/chat/FileWindow';
import { ToolWindowStateProvider } from '../src/components/project/chat/ToolWindowStateProvider';
import { ToolGroupCard } from '../src/components/project/chat/ToolGroupCard';
import type { ToolGroup } from '../src/components/project/chat/utils';

afterEach(cleanup);

const result = (isError = false): ToolGroup['result'] => ({
  type: 'tool_result',
  toolUseId: 'tool-1',
  content: isError ? 'Operation failed' : 'Operation completed',
  isError,
});

function Window({
  kind,
  outcome = result(),
  toolId,
}: {
  kind: string;
  outcome?: ToolGroup['result'];
  toolId?: string;
}) {
  return kind === 'command' ? (
    <CommandSheet
      input={{ command: 'echo completed', description: 'Check output' }}
      result={outcome}
      showCommand
      showDescription
      toolId={toolId}
    />
  ) : (
    <FileSheet
      name="Edit"
      input={{ file_path: '/example/sample.ts', old_string: 'before', new_string: 'after' }}
      result={outcome}
      toolId={toolId}
    />
  );
}

describe.each(['command', 'file'])('%s window controls', kind => {
  it('keeps missing results pending inline and fullscreen', () => {
    const { container } = render(
      <StrictMode>
        <Window kind={kind} outcome={null} />
      </StrictMode>
    );
    expect(container.querySelector('.cl-term-state')?.textContent).toBe('Pending');
    fireEvent.click(screen.getByRole('button', { name: 'Open fullscreen' }));
    expect(screen.getByRole('dialog').querySelector('.cl-term-state')?.textContent).toBe('Pending');
    expect(container.textContent).not.toContain('still running');
  });
  it('minimises to a status row and restores the same content', () => {
    const { container } = render(
      <StrictMode>
        <Window kind={kind} />
      </StrictMode>
    );
    const before = container.querySelector('.cl-term-body')?.textContent;
    fireEvent.click(screen.getByRole('button', { name: 'Minimize window' }));
    expect(container.querySelector('.cl-term-body')).toBeNull();
    const restore = screen.getByRole('button', { name: /^Restore / });
    expect(restore.textContent).toContain(kind === 'command' ? 'Check output' : 'sample.ts');
    expect(restore.textContent).toContain('Completed');
    expect(restore.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(restore);
    expect(container.querySelector('.cl-term-body')?.textContent).toBe(before);
  });

  it('updates a minimised pending call to an error without reopening it', () => {
    const ui = (outcome: ToolGroup['result']) => (
      <StrictMode>
        <Window kind={kind} outcome={outcome} />
      </StrictMode>
    );
    const { container, rerender } = render(ui(null));
    fireEvent.click(screen.getByRole('button', { name: 'Minimize window' }));
    expect(screen.getByRole('button', { name: /^Restore / }).textContent).toContain('Pending');
    rerender(ui(result(true)));
    expect(container.querySelector('.cl-term-body')).toBeNull();
    expect(screen.getByRole('button', { name: /^Restore / }).textContent).toContain('Error');
  });

  it('keeps keyboard focus on the control that replaces the clicked button', () => {
    render(
      <StrictMode>
        <Window kind={kind} />
      </StrictMode>
    );
    const minimize = screen.getByRole('button', { name: 'Minimize window' });
    minimize.focus();
    fireEvent.click(minimize);
    const restore = screen.getByRole('button', { name: /^Restore / });
    expect(document.activeElement).toBe(restore);
    fireEvent.click(restore);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Minimize window' }));
  });

  it('opens with green and returns with green or red, preserving copy controls', () => {
    const { container } = render(
      <StrictMode>
        <Window kind={kind} />
      </StrictMode>
    );
    const green = screen.getByRole('button', { name: 'Open fullscreen' });
    expect(green.classList.contains('g')).toBe(true);
    expect(container.querySelector('button[aria-label^="Copy"]')).toBeTruthy();
    fireEvent.click(green);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByRole('button', { name: 'Minimize window' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Exit fullscreen' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open fullscreen' }));
    const red = within(screen.getByRole('dialog')).getByRole('button', {
      name: 'Close fullscreen',
    });
    expect(red.classList.contains('r')).toBe(true);
    fireEvent.click(red);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(container.querySelector('.cl-term-body')).toBeTruthy();
  });
});

it.each(['command', 'file'])('shows a missing %s result as pending in the detail page', kind => {
  const { container } = render(
    <StrictMode>
      {kind === 'command' ? (
        <TerminalPage input={{ command: 'echo done' }} result={null} />
      ) : (
        <FileToolPage name="Read" input={{ file_path: '/example/sample.ts' }} result={null} />
      )}
    </StrictMode>
  );
  expect(container.querySelector('.cl-fview-foot')?.textContent).toContain('Pending');
  expect(container.textContent).toContain('no result recorded yet');
  expect(container.textContent).not.toContain('running');
});

it('never hides the command being reviewed for approval', () => {
  const { container } = render(
    <StrictMode>
      <CommandBlock input={{ command: 'npm test' }} showDescription />
    </StrictMode>
  );
  expect(container.querySelector('.cl-term-body')?.textContent).toContain('npm test');
  expect(screen.queryByRole('button', { name: 'Minimize window' })).toBeNull();
});

it('opens a file result containing only an image in fullscreen', () => {
  const image = {
    mediaType: 'image/png',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=',
  };
  render(
    <StrictMode>
      <FileSheet
        name="Read"
        input={{ file_path: '/example/pixel.png' }}
        result={{ ...result()!, content: '', images: [image] }}
      />
    </StrictMode>
  );
  expect(screen.getByRole('img', { name: 'pixel.png' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open fullscreen' }));
  const dialog = screen.getByRole('dialog');
  expect(within(dialog).getByRole('img', { name: 'pixel.png' }).getAttribute('src')).toBe(
    `data:${image.mediaType};base64,${image.data}`
  );
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close fullscreen' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

describe.each(['command', 'file'])('%s minimisation lifetime', kind => {
  it('remembers virtualised calls independently and resets for another transcript', () => {
    const ui = (visible: boolean, scope = 'session-a') => (
      <StrictMode>
        <ToolWindowStateProvider scope={scope}>
          {visible && <Window kind={kind} toolId="tool-1" />}
          <Window kind={kind} toolId="tool-2" />
        </ToolWindowStateProvider>
      </StrictMode>
    );
    const { rerender } = render(ui(true));
    fireEvent.click(screen.getAllByRole('button', { name: 'Minimize window' })[0]);
    expect(screen.getAllByRole('button', { name: 'Minimize window' })).toHaveLength(1);
    rerender(ui(false));
    expect(screen.queryByRole('button', { name: /^Restore / })).toBeNull();
    rerender(ui(true));
    expect(screen.getAllByRole('button', { name: /^Restore / })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Minimize window' })).toHaveLength(1);
    rerender(ui(true, 'session-b'));
    expect(screen.queryByRole('button', { name: /^Restore / })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Minimize window' })).toHaveLength(2);
  });

  it('does not share choices between mounted transcripts', () => {
    render(
      <StrictMode>
        <ToolWindowStateProvider scope="session-a">
          <Window kind={kind} toolId="tool-1" />
        </ToolWindowStateProvider>
        <ToolWindowStateProvider scope="session-b">
          <Window kind={kind} toolId="tool-1" />
        </ToolWindowStateProvider>
      </StrictMode>
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'Minimize window' })[0]);
    expect(screen.getAllByRole('button', { name: /^Restore / })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Minimize window' })).toHaveLength(1);
  });
});

it('retains a real transcript card by its tool-use id when it is remounted', () => {
  const group: ToolGroup = {
    use: { type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'echo done' } },
    result: result(),
  };
  const ui = (visible: boolean) => (
    <StrictMode>
      <ToolWindowStateProvider scope="session-a">
        {visible && <ToolGroupCard group={group} showDetails />}
      </ToolWindowStateProvider>
    </StrictMode>
  );
  const { rerender } = render(ui(true));
  fireEvent.click(screen.getByRole('button', { name: 'Minimize window' }));
  rerender(ui(false));
  rerender(ui(true));
  expect(screen.getByRole('button', { name: /^Restore / })).toBeTruthy();
});
