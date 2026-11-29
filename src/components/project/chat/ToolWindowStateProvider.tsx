import { useState, type ReactNode } from 'react';
import { createToolWindowState, ToolWindowStateContext } from './tool-window-state';

function ScopedToolWindowState({ children }: { children: ReactNode }) {
  const [store] = useState(createToolWindowState);
  return (
    <ToolWindowStateContext.Provider value={store}>{children}</ToolWindowStateContext.Provider>
  );
}

export function ToolWindowStateProvider({
  scope,
  children,
}: {
  scope: string;
  children: ReactNode;
}) {
  // The SDK chat keeps its scroll key as the session id arrives mid-life.
  return <ScopedToolWindowState key={scope}>{children}</ScopedToolWindowState>;
}
