import type {IndexedSession} from './desktop.js';

export type ReturnSuggestionSignal = 'pinned' | 'takeover' | 'opened' | 'linked' | 'recent';
export type ReturnSuggestion = {
  session: IndexedSession;
  projectName: string | null;
  reason: string;
  signal: ReturnSuggestionSignal;
};
export type ReturnSuggestionsState = {limit: number; suggestions: ReturnSuggestion[]};
export type ReturnSuggestionsCommand = {op:'list'} | {op:'set-limit'; limit:number};
