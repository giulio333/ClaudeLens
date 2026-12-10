import { createContext } from 'react';
import type { SessionSummary } from '../../../hooks/useIPC';

export const OpenMemoryHistoryTurn = createContext<
  ((hash: string, session: SessionSummary, messageUuid: string) => void) | null
>(null);
