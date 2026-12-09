const rec = value => !!value && typeof value === 'object' && !Array.isArray(value);
const keys = (value, names) => rec(value) && Object.keys(value).length === names.length && names.every(name=>Object.hasOwn(value,name));
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/+@-]{0,255}$/.test(value);
const text = (value,max=4096) => typeof value === 'string' && value.length > 0 && value.length <= max && Boolean(value.trim()) && value.trim()===value && !/[\p{Cc}\p{Cf}]/u.test(value);
export const operatorRef = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const plain = given => keys(given,['value'])&&text(given.value,256) || keys(given,['typed'])&&text(given.typed) || keys(given,['number'])&&Number.isInteger(given.number)&&given.number>=1&&given.number<=9;
export function isDecisionOperatorRequest(value) {
  if (!rec(value)) return false;
  if (value.op==='list') return keys(value,['op']);
  if (!id(value.id)) return false;
  if(value.op==='show') return keys(value,['op','id']);
  if(!operatorRef(value.ref)) return false;
  if(value.op==='dismiss') return keys(value,['op','id','ref']);
  return value.op==='answer'&&keys(value,['op','id','ref','answer'])&&plain(value.answer);
}
export const DECISION_OPERATOR_HELP = `  actions list|show ID [--json]  exact current Action Item rows and revision refs\n  actions answer ID VALUE|--number N|--typed TEXT --ref REF | dismiss ID --ref REF  separately native-confirmed choices or dismissal\n  open actions --item ID  open exact waiting card\n  actions discuss ID  attach context to main composer unsent\n  actions review ID | link ID ORDINAL  focus a linked native review or external link, for human handoff\n  actions local-test ID [--refresh|--back|--guide 1|2]  inspect optional preview and focus guides (then open file PATH); no server starts\n`;
export function parseDecisionOperator(args) {
  const words=[...args];let json=false;
  if(words.at(-1)==='--json'){words.pop();json=true;}
  if(words.length===1&&['help','-h','--help'].includes(words[0]))return {help:true};
  const op=words.shift();let request={op};
  if(op!=='list')request.id=words.shift();
  if(op==='answer') {
    const first=words.shift();
    if(first==='--typed')request.answer={typed:words.shift()?.trim()};
    else if(first==='--number'&&/^[1-9]$/.test(words[0]??''))request.answer={number:Number(words.shift())};
    else if(typeof first==='string'&&!first.startsWith('--'))request.answer={value:first};
  }
  if(!['list','show'].includes(op)&&words[0]==='--ref'){words.shift();request.ref=words.shift();}
  if(words.length||!isDecisionOperatorRequest(request))throw Error('Invalid actions request. Inspect the current item and use its ref. Run hobkin actions --help.');
  return {request,json};
}
