import type { ExperimentStartAction, ExperimentReceipt } from './experiment-start-contract.mjs';
export type ChatTarget = string;
export type ChatWindowAction = {kind:'chat-window';target:ChatTarget} & (
  ExperimentStartAction |
  {op:'draft-show'|'draft-list'|'draft-keep'|'open-prompt'|'commands'|'command-cancel'|'attach-image'|'selection'|'pet-handoff'} |
  {op:'take-back'|'interrupt-send'|'stop-handoff';run:string;generation:string} |
  {op:'transcript-show';since?:string} |
  {op:'draft-set'|'draft-append';text:string} |
  {op:'draft-restore'|'draft-delete'|'detach-image'|'detach-quote'|'quote-selection'|'transcript-handoff';id:string} |
  {op:'transcript-fold';id:string;expanded:boolean} |
  {op:'complete'|'command-handoff';name:string} |
  {op:'detach-context'|'attach-context';id:string;contextKind:'report'|'routine'|'item'}
);
export type ChatDraftMetadata = { hasText:boolean; writable:boolean; editor:boolean; slashVisible:boolean; images:{id:string;pending:boolean}[]; quotes:string[]; kept:string[]; context:{kind:'report'|'routine'|'item';id:string}|null; problemPresent:boolean };
export type TranscriptControl = {ref:string;kind:'fold'|'copy'|'gloss'|'link'|'inline'|'pet-use'|'pet-replace'|'memory-see'|'memory-undo';expanded:boolean|null};
export type TranscriptRow = {id:string;controls:TranscriptControl[]};
export type ChatWindowReceipt = { op:ChatWindowAction['op']; target:string; state:ChatDraftMetadata; commands:{name:string;source:'hobkin'|'pi'|'claude'|'antigravity';count:number}[]|null; handoff:'execute-in-composer'|'choose-image'|'choose-delete'|'copy-in-window'|'gloss-in-window'|'link-in-window'|'inline-in-window'|'pet-use-in-window'|'pet-replace-in-window'|'memory-see-in-window'|'memory-undo-in-window'|'pet-in-window'|'take-back-in-composer'|'interrupt-in-composer'|'stop-in-composer'|'start-in-window'|null; chosen:string|null; transcript:TranscriptRow[]|null; noEffect?:true; experiment?: ExperimentReceipt };
export function chatTarget(value:unknown): value is string;
export function chatCommand(value:unknown): value is string;
export function isChatWindowAction(value:unknown): value is ChatWindowAction;
export function isChatWindowView(value:unknown): boolean;
export function matchesChatWindow(action:unknown, view:unknown): boolean;
export const CHAT_HELP:string;
export function parseChatWindow(command:string,args:string[]): {action:ChatWindowAction;json:boolean}|{help:true};
