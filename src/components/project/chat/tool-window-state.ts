import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { RefObject } from 'react';

export function createToolWindowState() {
  const minimized = new Set<string>();
  const listeners = new Set<() => void>();
  return {
    has: (id: string) => minimized.has(id),
    set(id: string, value: boolean) {
      if (minimized.has(id) === value) return;
      if (value) minimized.add(id);
      else minimized.delete(id);
      listeners.forEach(listener => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const ToolWindowStateContext = createContext<ReturnType<
  typeof createToolWindowState
> | null>(null);

/** The transcript owns choices across virtual-row unmounts. Standalone detail
 *  windows use their own store, never a module-global cache or disk state. */
export function useToolWindowMinimized(
  id?: string
): [boolean, (value: boolean) => void, RefObject<HTMLDivElement | null>] {
  const shared = useContext(ToolWindowStateContext);
  const [local] = useState(createToolWindowState);
  const store = shared && id ? shared : local;
  const key = id ?? '';
  const snapshot = useCallback(() => store.has(key), [store, key]);
  const minimized = useSyncExternalStore(store.subscribe, snapshot);
  const windowRef = useRef<HTMLDivElement>(null);
  const focusAfterToggle = useRef(false);
  useLayoutEffect(() => {
    if (!focusAfterToggle.current) return;
    focusAfterToggle.current = false;
    windowRef.current
      ?.querySelector<HTMLButtonElement>(minimized ? '.cl-term-restore' : '.cl-term-lights .y')
      ?.focus();
  }, [minimized]);
  const setMinimized = useCallback(
    (value: boolean) => {
      focusAfterToggle.current = true;
      store.set(key, value);
    },
    [store, key]
  );
  return [minimized, setMinimized, windowRef];
}
