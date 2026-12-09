export const PROOF_OPEN_USAGE = 'hobkin open proof RUN [--part run|graph|math [--failure|--step N|--definition D]] [--json]\n       hobkin open proof RUN --part graph [--view path|around|grouped] [--lens LABEL] [--search TEXT] [--state QUALIFIED] [--json]\n       hobkin open proof RUN --part math [--mode math|words|both] [--steps all|fewer] [--json]\n       hobkin open proof RUN --adjacent previous|next [--json]';
export const isProofId = value => typeof value === 'string' && value.length <= 255 && /^\d{8}-\d{6}-[a-z0-9-]+-[a-z0-9]{4}$/.test(value);
export const isProofPart = value => ['run', 'graph', 'math'].includes(value);
export const isProofStep = value => Number.isSafeInteger(value) && value > 0;
export const isProofDefinition = value => typeof value === 'string' && /^(?:[A-Za-z_][A-Za-z0-9_]{0,127}|THEOREM line [1-9]\d{0,8})$/.test(value);
const exact = (v, keys) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));

const displayText = v => typeof v === 'string' && v.length <= 512 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v);
const label = v => displayText(v) && !!v.trim();
const choice = (v, choices) => v === null || choices.includes(v);
const isDisplay = (part, o) => part === 'graph' ? exact(o,['view','lens','search','state']) && choice(o.view,['path','around','grouped']) && [o.lens,o.state].every(v=>v===null || label(v)) && (o.search===null || displayText(o.search)) && Object.values(o).some(v=>v!==null) : part === 'math' && exact(o,['mode','steps']) && choice(o.mode,['math','words','both']) && choice(o.steps,['all','fewer']) && Object.values(o).some(v=>v!==null);
const adjacent = v => v === 'previous' || v === 'next';
export function isOpenProofAction(action) {
  if (action?.kind==='open-proof' && isProofId(action.id)) {
    if (exact(action,['kind','id','part','options'])) return isDisplay(action.part,action.options);
    if (exact(action,['kind','id','adjacent'])) return adjacent(action.adjacent);
  }
  return !!action && exact(action, ['kind','id','part','step','failure','definition']) && action.kind === 'open-proof' && isProofId(action.id) && isProofPart(action.part) && typeof action.failure === 'boolean' && (action.step === null || isProofStep(action.step)) && (action.definition === null || action.part === 'math' && isProofDefinition(action.definition)) && Number(action.failure)+Number(action.step !== null)+Number(action.definition !== null) <= 1 && (action.part !== 'run' || (!action.failure && action.step === null));
}
export function matchesProofWindow(action, view) {
  if (!isOpenProofAction(action) || !exact(view, ['screen','revision','visible','focus','overlay','selection','overlayStack','proofWindow'])) return false;
  const v = view.proofWindow;
  if (!(view.screen === 'proof' && view.visible === true && Number.isSafeInteger(view.revision) && view.revision >= 0 && view.focus === null && view.overlay === null && view.selection === null && Array.isArray(view.overlayStack) && view.overlayStack.length === 0)) return false;
  if ('options' in action) return exact(v,['id','part','options']) && v.id===action.id && v.part===action.part && isDisplay(v.part,v.options) && Object.keys(action.options).every(k=>v.options[k]===action.options[k]);
  if ('adjacent' in action) return exact(v,['id','source','adjacent']) && v.source===action.id && isProofId(v.id) && v.id!==v.source && v.adjacent===action.adjacent;
  return exact(v,['id','part','step','failure','definition']) && v.id === action.id && v.part === action.part && v.failure === action.failure && v.definition === action.definition && (action.failure ? isProofStep(v.step) : v.step === action.step);
}

export function isProofWindowView(view) {
  const receipt = view?.proofWindow;
  if (receipt && exact(receipt,['id','part','options'])) return matchesProofWindow({kind:'open-proof',...receipt},view);
  if (receipt && exact(receipt,['id','source','adjacent'])) return matchesProofWindow({kind:'open-proof',id:receipt.source,adjacent:receipt.adjacent},view);
  if (!receipt || !exact(receipt,['id','part','step','failure','definition'])) return false;
  const { id, part, step, failure, definition } = receipt;
  return matchesProofWindow({kind:'open-proof',id,part,step:failure ? null : step,failure,definition},view);
}

export function parseProofOpen(args) {
  const [id, ...words] = args;
  const action = {kind:'open-proof',id,part:'run',step:null,failure:false,definition:null};
  let json = false, part = false;
  const display = {};
  let direction;
  const invalid = () => {throw Error(`Usage: ${PROOF_OPEN_USAGE}`);};
  while (words.length) {
    const flag=words.shift();
    switch (flag) {
      case '--view': case '--lens': case '--search': case '--state': case '--mode': case '--steps': { const key=flag.slice(2); if(Object.hasOwn(display,key)||!words.length||words[0].startsWith('--')) invalid(); display[key]=words.shift(); break; }
      case '--adjacent': if(direction!==undefined||!words.length) invalid(); direction=words.shift(); break;
      case '--part': if (part) invalid(); part = true; action.part=words.shift(); break;
      case '--step': {if(action.step!==null) invalid(); const v=words.shift(); if(!/^[1-9]\d*$/.test(v ?? '')) invalid(); action.step=Number(v);break;}
      case '--failure': if(action.failure) invalid(); action.failure=true;break;
      case '--definition': if(action.definition!==null) invalid(); action.definition=words.shift();break;
      case '--json': if(json) invalid();json=true;break;
      default:invalid();
    }
  }
  let result=action;
  if (direction!==undefined || Object.keys(display).length) {
    if(action.failure || action.step!==null || action.definition!==null) invalid();
    if(direction!==undefined){if(part||Object.keys(display).length)invalid(); result={kind:'open-proof',id,adjacent:direction};}
    else {if(!part)invalid(); result={kind:'open-proof',id,part:action.part,options:{...(action.part==='graph'?{view:null,lens:null,search:null,state:null}:{mode:null,steps:null}),...display}};}
  }
  if (!isOpenProofAction(result)) invalid();
  return {action:result,json};
}
