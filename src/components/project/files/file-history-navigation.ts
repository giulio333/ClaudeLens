import { createContext } from 'react';
import type { SessionSummary } from '../../../hooks/useIPC';

export const OpenFileHistoryTurn = createContext<
  ((hash: string, session: SessionSummary, messageUuid: string, rel?: string) => void) | null
>(null);

export const FileHistoryOpener = createContext<((path: string) => (() => void) | undefined) | null>(
  null
);
