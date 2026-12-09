const targets=['lead','fast','mid','high','max'];
const exact=(a,keys)=>a&&typeof a==='object'&&!Array.isArray(a)&&Object.keys(a).length===keys.length&&keys.every(k=>Object.hasOwn(a,k));
const text=(v,max)=>typeof v==='string'&&v.length<=max&&!/[\p{Cc}\p{Cf}]/u.test(v);
const modelId=v=>typeof v==='string'&&/^[\w.-]+\/[\w./:@+-]{1,220}$/.test(v);
const token=v=>typeof v==='string'&&/^[a-z0-9-]{1,100}$/i.test(v);
export function isModelPickerAction(a){
 if(a?.kind!=='model-picker-window')return false;
 const base=['kind','op'];
 if(a.op==='status')return exact(a,base);
 const guard=[...base,'draft','revision','generation'];
 if(!token(a.draft)||!Number.isSafeInteger(a.revision)||a.revision<0||!Number.isSafeInteger(a.generation)||a.generation<0)return false;
 if(a.op==='cancel')return exact(a,guard);
 if(!targets.includes(a.target))return false;
 const at=[...guard,'target'];
 if(a.op==='target'||a.op==='back')return exact(a,at);
 if(a.op==='search')return exact(a,[...at,'search'])&&text(a.search,100);
 return ['highlight','choose'].includes(a.op)&&exact(a,[...at,'model'])&&modelId(a.model);
}
export function matchesModelPickerView(a,v){
 if(!isModelPickerAction(a)||!isModelPickerView(v))return false;
 const r=v.modelPicker;
 if(!r||r.op!==a.op)return false;
 if(a.op==='status')return v.overlay==='dialog'&&token(r.draft)&&r.effect==='inspected';
 if(r.draft!==a.draft||r.generation!==a.generation||r.revision!==a.revision+1)return false;
 if(a.op==='cancel')return r.effect==='discarded'&&v.overlay===null;
 if(v.overlay!=='dialog')return false;
 if(a.op==='back')return r.effect==='back'&&r.target===null;
 if(a.op==='choose')return r.effect==='drafted'&&r.target===null&&r.chosenTarget===a.target&&r.model===a.model&&r.values[a.target].model===a.model;
 if(a.op==='highlight')return r.effect==='highlighted'&&r.target===a.target&&r.highlight===a.model;
 if(a.op==='search')return r.effect==='filtered'&&r.target===a.target&&r.search===a.search;
 return a.op==='target'&&r.effect==='opened'&&r.target===a.target;
}
const binding=b=>exact(b,['model','effort'])&&(b.model===null||text(b.model,200))&&(b.effort===null||text(b.effort,30));
const bindings=v=>exact(v,targets)&&targets.every(t=>binding(v[t]));
export function isModelPickerView(v){
 const r=v?.modelPicker;
 if(!exact(v,['screen','revision','visible','focus','overlay','selection','overlayStack','modelPicker'])||v.screen!=='tiers'||v.visible!==true||v.focus!==null||v.selection!==null||!Number.isSafeInteger(v.revision)||!r)return false;
 const keys=['op','draft','revision','generation','target','search','highlight','options','values','saved','activeLead','effect'];
 if(!exact(r,r.op==='choose'?[...keys,'model','chosenTarget']:keys)||!token(r.draft)||!Number.isSafeInteger(r.revision)||r.revision<0||!Number.isSafeInteger(r.generation)||r.generation<0||!bindings(r.saved)||!bindings(r.values)||!(r.activeLead===null||binding(r.activeLead))||!text(r.search,100)||!Array.isArray(r.options)||!r.options.every(modelId)||!(r.target===null||targets.includes(r.target))||!(r.highlight===null||r.options.includes(r.highlight)))return false;
 const effects={status:'inspected',target:'opened',search:'filtered',highlight:'highlighted',choose:'drafted',back:'back',cancel:'discarded'};
 if(!Object.hasOwn(effects,r.op)||effects[r.op]!==r.effect||r.op==='choose'&&(!modelId(r.model)||!targets.includes(r.chosenTarget)||r.values[r.chosenTarget].model!==r.model))return false;
 if(r.target===null&&(r.search!==''||r.options.length!==0||r.highlight!==null))return false;
 if(['target','search','highlight'].includes(r.op)&&r.target===null||['choose','back','cancel'].includes(r.op)&&r.target!==null)return false;
 return r.op==='cancel'?v.overlay===null&&Array.isArray(v.overlayStack)&&v.overlayStack.length===0:v.overlay==='dialog'&&Array.isArray(v.overlayStack)&&v.overlayStack.length===1&&v.overlayStack[0]==='dialog';
}
export const MODEL_PICKER_HELP='models picker status | target TARGET | search TARGET TEXT | highlight TARGET MODEL | choose TARGET MODEL | back TARGET | cancel [--draft ID --revision N --generation N] [--json]\n  Open tiers first. All except status require the inspected draft, revision and generation. Choose changes a draft only; Back keeps it and Cancel discards it. Saved and active are the window’s last observations, not a fresh config read. Apply remains native or use the separately confirmed models select path after discarding the draft.';
export function parseModelPickerArgs(args){
 if(args[0]!=='picker')return undefined;
 if(args.length===2&&['help','--help','-h'].includes(args[1]))return {help:true};
 const words=args.slice(1),json=words.at(-1)==='--json';if(json)words.pop();const op=words.shift();const action={kind:'model-picker-window',op};
 if(op!=='status'){
  if(op!=='cancel')action.target=words.shift();
  if(op==='search')action.search=words.shift();
  if(op==='choose'||op==='highlight')action.model=words.shift();
  if(words.length!==6||words[0]!=='--draft'||words[2]!=='--revision'||words[4]!=='--generation'||!/^\d+$/.test(words[3])||!/^\d+$/.test(words[5]))throw Error('Invalid model picker guard.');
  action.draft=words[1];action.revision=Number(words[3]);action.generation=Number(words[5]);words.length=0;
 }
 if(words.length||!isModelPickerAction(action))throw Error('Invalid model picker control.');return {action,json};
}
