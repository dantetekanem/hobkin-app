import { isCodeAction,parseCodeArgs,matchesCode,REVIEW_CODE_HELP } from './review-code-contract.mjs';
import { isEvidenceAction,parseEvidenceArgs,matchesEvidence,EVIDENCE_USAGE } from './review-evidence-contract.mjs';
import { isNotesAction,parseNotesArgs,matchesNotes,NOTES_HELP } from './review-notes-contract.mjs';
import { exactId,sha } from './review-journey-contract.mjs';
import { isVerdictFocusAction,matchesVerdictFocus } from './review-verdict-focus-contract.mjs';
import {isSuggestionAction,parseSuggestionArgs,matchesSuggestion,SUGGESTION_HELP} from './review-suggestion-contract.mjs';
export const REVIEW_DETAIL_HELP=REVIEW_CODE_HELP+EVIDENCE_USAGE+'\n'+NOTES_HELP+'\n'+SUGGESTION_HELP;
export function parseReviewDetailArgs(command,args){const parsed=parseSuggestionArgs(command,args)??parseCodeArgs(command,args)??parseEvidenceArgs(command,args)??(command==='reviews'?parseNotesArgs(args[0],args.slice(1)):undefined);if(parsed&&!isReviewDetailAction(parsed.action))throw Error(REVIEW_DETAIL_HELP);return parsed;}
export function isReviewDetailAction(a){return exactId(a?.id)&&sha(a?.head)&&(a.layer===(a.id.startsWith('change:')?a.id.split(':')[2]:`#${a.id.split('/').at(-1)}`))&&new TextEncoder().encode(JSON.stringify(a)).byteLength<=4096&&(isCodeAction(a)||isEvidenceAction(a)||isNotesAction(a)||isVerdictFocusAction(a)||isSuggestionAction(a));}
export function matchesReviewDetail(action,v){
 if(!isReviewDetailAction(action)||!v||Object.keys(v).sort().join('|')!==['screen','revision','visible','focus','overlay','selection','overlayStack','reviewDetail'].sort().join('|')||v.visible!==true||v.focus!==null||v.selection!==action.id||!Array.isArray(v.overlayStack)||!(v.overlay===null&&v.overlayStack.length===0||(action.op==='verdict-focus'||isSuggestionAction(action))&&v.overlay==='dialog'&&v.overlayStack.length===1&&v.overlayStack[0]==='review-verdict')||!Number.isSafeInteger(v.revision)||v.revision<0||!v.reviewDetail||Object.keys(v.reviewDetail).sort().join('|')!=='action|state')return false;
 if(!isReviewDetailAction(v.reviewDetail.action))return false;
 if(action.op==='verdict-focus'&&(!v.reviewDetail.state||Object.keys(v.reviewDetail.state).sort().join('|')!=='control|status'||typeof v.reviewDetail.state.control!=='string'||v.reviewDetail.state.control.length>512||/[\p{Cc}\p{Cf}]/u.test(v.reviewDetail.state.control)))return false;
 if(v.screen!==(action.op==='proof-full'?'proof':'review'))return false;
 return isSuggestionAction(action)?matchesSuggestion(action,v):isCodeAction(action)?matchesCode(action,v):isEvidenceAction(action)?matchesEvidence(action,v):isNotesAction(action)?matchesNotes(action,v):matchesVerdictFocus(action,v);
}
export function isReviewDetailView(v){return matchesReviewDetail(v?.reviewDetail?.action,v);}
