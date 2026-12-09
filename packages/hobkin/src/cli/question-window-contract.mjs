const text = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max && !/[\p{Cc}\p{Cf}]/u.test(v) && Boolean(v.trim());
const id = v => text(v, 64);
const keys = (v, fields) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === fields.length && fields.every(k => Object.hasOwn(v,k));
export function isQuestionStepReply(r) {
  if (keys(r,['value'])) return text(r.value,80);
  if (keys(r,['typed'])) return text(r.typed,1000);
  return (keys(r,['values']) || keys(r,['values','typed'])) && Array.isArray(r.values) && r.values.length >= 1 && r.values.length <= 6 && r.values.every(v => text(v,80)) && new Set(r.values).size === r.values.length && (!Object.hasOwn(r,'typed') || text(r.typed,1000));
}
const answers = v => Array.isArray(v) && v.length >= 1 && v.length <= 4 && v.every(isQuestionStepReply);
export function isQuestionWindowAction(a) {
  if (!a || a.kind !== 'question-window') return false;
  const base=['kind','op'];
  if (a.op==='current') return keys(a,base);
  if (!id(a.id)) return false;
  if (a.op==='open') return keys(a,[...base,'id']);
  if (!id(a.revision)) return false;
  if (['defer','submit','review','receipt'].includes(a.op)) return keys(a,[...base,'id','revision']);
  if (a.op==='step') return keys(a,[...base,'id','revision','step']) && Number.isInteger(a.step) && a.step >= 1 && a.step <= 4;
  return a.op==='answer' && keys(a,[...base,'id','revision','answers']) && answers(a.answers);
}
export function isQuestionWindowView(v) {
  if (!keys(v,["screen","revision","visible","focus","overlay","selection","question"]) || v.screen!=="questions" || !Number.isSafeInteger(v.revision) || v.revision<0 || v.visible!==true || v.focus!==null || v.selection!==null || ![null,"question"].includes(v.overlay)) return false;
  const r=v.question;
  if (!r || (v.overlay===null)!==["waiting","answered","deferred"].includes(r.state)) return false;
  const action={kind:"question-window",op:r.op,...(r.op!=="current"?{id:r.id}:{}),...(!["current","open"].includes(r.op)?{revision:r.revision}:{}),...(r.op==="step"?{step:r.at+1}:{}),...(r.op==="answer"?{answers:r.given}:{})};
  return matchesQuestionWindowReceipt(action,r);
}
export const QUESTION_HELP = `  questions current | open ID\n  questions answer ID --revision REV --value V|--typed TEXT|--answers-json -  stage exact answers unsent for human review\n  questions step ID --revision REV --step N | review ID --revision REV\n  questions submit ID --revision REV | defer ID --revision REV  point out native Send/Answer or Later; human must operate it\n  questions receipt ID --revision REV  report only an acknowledged native terminal answer or Later in this window\n`;
export function parseQuestionsArgs(args, input) {
  const w=[...args], op=w.shift(), action={kind:'question-window',op};
  if (['--help','-h','help'].includes(op) && !w.length) return {help:true};
  const invalid=()=>{throw Error('Invalid question window operation. Run hobkin questions --help.')};
  if (op!=='current') action.id=w.shift();
  let json=false;
  while(w.length){const flag=w.shift();
    if(flag==='--json'&&!json)json=true;
    else if(flag==='--revision'&&!action.revision)action.revision=w.shift();
    else if(flag==='--step'&&action.step===undefined)action.step=Number(w.shift());
    else if(flag==='--value'&&!action.answers)action.answers=[{value:w.shift()}];
    else if(flag==='--typed'&&!action.answers)action.answers=[{typed:w.shift()}];
    else if(flag==='--answers-json'&&!action.answers&&w.shift()==='-'&&typeof input==='string'&&input.length<=4096){try{action.answers=JSON.parse(input)}catch{invalid()}}
    else invalid();
  }
  if(!isQuestionWindowAction(action)||JSON.stringify(action).length>4096)invalid();
  return {action,json};
}
const optionalText = (v,k,max) => !Object.hasOwn(v,k) || text(v[k],max);
const fields = (v,allowed) => v && typeof v==='object' && !Array.isArray(v) && Object.keys(v).every(k=>allowed.includes(k));
const stepOk = s => fields(s,['question','header','tldr','choices','multiple','other']) && text(s.question,4000) && optionalText(s,'header',4000) && optionalText(s,'tldr',4000) && (!Object.hasOwn(s,'multiple') || typeof s.multiple==='boolean') && typeof s.other==='boolean' && Array.isArray(s.choices) && s.choices.length>0 && s.choices.length<=6 && s.choices.every(c=>fields(c,['value','label','description']) && text(c.value,80) && text(c.label,4000) && optionalText(c,'description',4000));
const sameAnswers = (a,b) => a.length===b.length && a.every((r,i)=>{
  const q=b[i]; if(!r||!q)return r===q;
  return r.value===q.value && r.typed===q.typed && JSON.stringify(r.values)===JSON.stringify(q.values);
});
export function matchesQuestionWindowReceipt(a,r){
  if(!isQuestionWindowAction(a)||!keys(r,['op','id','revision','from','state','at','steps','given'])||r.op!==a.op||!id(r.id)||!id(r.revision)||!text(r.from,4000)||!['waiting','open','review','human-submit','human-later','answered','deferred'].includes(r.state)||!Array.isArray(r.steps)||!r.steps.length||r.steps.length>4||!r.steps.every(stepOk)||!Array.isArray(r.given)||r.steps.length!==r.given.length||!r.given.every(q=>q===null||isQuestionStepReply(q))||!Number.isInteger(r.at)||r.at<0||r.at>r.steps.length)return false;
  if(a.id!==undefined&&(a.id!==r.id||a.revision!==undefined&&a.revision!==r.revision))return false;
  if(a.op==='receipt')return (r.state==='answered'&&r.given.every(Boolean))||(r.state==='deferred'&&r.given.every(q=>q===null));
  if(a.op==='answer'&&!sameAnswers(r.given,a.answers))return false;
  if(a.op==='submit')return r.state==='human-submit'&&r.given.every(Boolean);
  if(a.op==='defer')return r.state==='human-later';
  if(a.op==='open')return ['open','review'].includes(r.state);
  if(a.op==='step')return r.at===a.step-1&&r.state==='open';
  if(a.op==='review')return r.state==='review'&&r.at===r.steps.length&&r.given.every(Boolean);
  return ['waiting','open','review'].includes(r.state);
}
