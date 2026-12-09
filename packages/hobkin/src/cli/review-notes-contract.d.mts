import type { Note, NoteTarget, NoteIntent, NoteDraft } from '#shared/review/notes.ts'
export type NotesIdentity={kind:'review-detail';id:string;repo:string;head:string;layer:string}
type Modified={revision:string}
export type NotesAction=NotesIdentity & ({op:'notes-list'|'notes-agent'} | (Modified & (
  {op:'notes-show';note:string} | {op:'notes-remove';note:string} | {op:'notes-add'|'notes-draft';intent:NoteIntent;text:string} |
  {op:'notes-edit';note:string;intent:NoteIntent;text:string} | {op:'notes-cancel'|'notes-reopen'|'notes-save'|'notes-discuss'} | {op:'notes-ask';text:string}
)))
export interface NotesReceipt {
  revision:string; target:{step:string;target:NoteTarget}|null; notes:Note[];
  draft:NoteDraft|null;
  editor:{step:string;target:NoteTarget;editing?:string;ask?:true}|null;
  agent:{open:boolean;busy:boolean;recipient:string|null;pending:{key:string;state:'sending'|'queued'|'taken'|'failed'}[]};
  discussion:'none'|'requested'|'admitted'|'declined'|'failed'; shown:string|null;
}
export const NOTES_HELP:string
export function isNotesAction(a:unknown):a is NotesAction
export function parseNotesArgs(command:string,args:string[]):{action:NotesAction;json:boolean}|undefined
export function matchesNotes(a:NotesAction,v:unknown):boolean
