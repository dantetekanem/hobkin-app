import { readLocalDigestMessages } from './view.mjs';

const idOf = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id);
const lineOf = item => {
  if (!item || typeof item.content !== 'string' || !item.content.trim()) return null;
  const level = ['P0','P1','P2','P3'].includes(item.level) ? item.level : null;
  return { text: item.content.trim(), level,
    ...(typeof item.category === 'string' && item.category ? {category:item.category} : {}),
    ...(Number.isInteger(item.foldedCount) && item.foldedCount > 1 ? {foldedCount:item.foldedCount} : {}) };
};
function record(row) {
  if (row.role !== 'notice' || !idOf(row.id) || typeof row.content !== 'string' || !row.content.trim() || !Array.isArray(row.digest?.items)) return null;
  const lines = row.digest.items.map(lineOf).filter(Boolean);
  if (!lines.length) return null;
  const [point, ...rest] = row.content.split('\n').map(text=>text.trim());
  return { id:row.id, at:typeof row.at === 'string' || Number.isFinite(row.at) ? row.at : null, point:point || 'Digest', notes:rest.filter(text=>text && !text.startsWith('- ')), lines };
}
const asJson = value => `${JSON.stringify(value,null,2).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,c=>c==='\n'?c:c.split('').map(unit=>`\\u${unit.charCodeAt(0).toString(16).padStart(4,'0')}`).join(''))}\n`;
const clean = text => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,' ');
export function readDigestCommand(root,args,output) {
  const words = [...args];
  const json = words.at(-1) === '--json';
  if (json) words.pop();
  const [op,id] = words;
  if (words.length === 1 && ['help','--help','-h'].includes(op)) { output.write('Usage: hobkin digest list | show NOTICE [--json]\n'); return 0; }
  if (!(op === 'list' && words.length === 1 || op === 'show' && words.length === 2 && idOf(id))) throw Error('Usage: hobkin digest list | show NOTICE [--json]');
  const notices = readLocalDigestMessages(root);
  const counts = new Map();
  for (const row of notices) counts.set(row.id,(counts.get(row.id) ?? 0)+1);
  const digests = notices.filter(row=>counts.get(row.id)===1).map(record).filter(Boolean);
  if (op === 'list') {
    const list = digests.map(({id,at,point,lines})=>({id,at,point,count:lines.length}));
    output.write(json ? asJson(list) : list.map(row=>clean(`${row.id}  ${row.at ?? ''}  ${row.point} (${row.count})`)+'\n').join(''));
  } else {
    const digest = digests.find(row=>row.id===id);
    if (!digest) throw Error('Unknown or ambiguous recorded digest notice.');
    const {lines,...rest} = digest;
    const grouped = lines.some(line=>line.category);
    const groups = new Map();
    for (const line of lines) {
      const group = !grouped ? 'Digest items' : ['P0','P1'].includes(line.level) ? 'For today' : line.category ?? 'general';
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(line);
    }
    const order = ['For today','communication','calendar','finances','health','code','projects','home','life','dream','catch-up','general'];
    const sorted = [...groups].sort(([a],[b])=>a==='work'?1:b==='work'?-1:order.includes(a)&&order.includes(b)?order.indexOf(a)-order.indexOf(b):order.includes(a)?-1:order.includes(b)?1:a.localeCompare(b));
    const result = {...rest,groups:sorted.map(([group,lines])=>({group,lines}))};
    output.write(json ? asJson(result) : [rest.id,rest.point,...rest.notes,...result.groups.flatMap(({group,lines})=>[group,...lines.map(line=>`- ${line.text}${line.foldedCount ? ` (${line.foldedCount} updates folded)` : ''}`)])].map(clean).join('\n')+`\nOpen digest ${id} in the live window for currently available destinations.\n`);
  }
  return 0;
}
