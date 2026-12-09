import { STATISTICS_CHARTS, validDay } from './statistics-contract.mjs';

export function parseMetricsArgs(args) {
  const result = {days: 30};
  const seen = new Set();
  for (let i=0; i<args.length; i+=2) {
    const key = args[i]?.slice(2), value = args[i+1];
    if (!args[i]?.startsWith('--') || !['days','project','chart','from','to'].includes(key) || !value || seen.has(key)) throw Error('Usage: hobkin work metrics --days 7|30|90 [--project SLUG --chart CHART --from DAY --to DAY]');
    seen.add(key); result[key] = key === 'days' ? Number(value) : value;
  }
  if (![7,30,90].includes(result.days) || seen.has('days') && !['7','30','90'].includes(args[args.indexOf('--days')+1]) || result.project && !/^[a-z0-9][a-z0-9-]{0,59}$/.test(result.project) || result.chart && !STATISTICS_CHARTS.includes(result.chart) || !!result.from !== !!result.to || result.from && (!validDay(result.from) || !validDay(result.to) || result.from > result.to || !['merged','first-pass','ai-reviews','proofs','tokens'].includes(result.chart))) throw Error('Invalid statistics selection.');
  return result;
}

const bad = () => { throw Error('Invalid statistics receipt.'); };
const record = v => v && typeof v === 'object' && !Array.isArray(v);
const count = v => Number.isSafeInteger(v) && v >= 0;
const numberOrNull = v => v === null || Number.isFinite(v) && v >= 0;
const words = v => typeof v === 'string' && v.length <= 4096;
const keys = (value, required, optional=[]) => record(value) && required.every(key=>Object.hasOwn(value,key)) && Object.keys(value).every(key=>required.includes(key)||optional.includes(key));
const fields = ['started','finished','mergedByItself','mergedByYou','declined','sentBack','firstPass','reviewsSafe','reviewsRisky','reviewsFailed','proofsHold','proofsBroken','questions','stops','tokens','regressed'];
const dayBucket = v => keys(v,['day',...fields],['reviewTokens']) && validDay(v.day) && fields.every(key=>count(v[key])) && (!Object.hasOwn(v,'reviewTokens') || count(v.reviewTokens));
const rateFields = ['byItselfShare','firstPassRate','sentBackPerMerged','riskyShare','regressedShare','tokensPerMerged'];
const rates = v => keys(v,['merged',...rateFields]) && count(v.merged) && rateFields.every(key=>numberOrNull(v[key]));
const span = v => keys(v,['median','p90','count']) && numberOrNull(v.median) && numberOrNull(v.p90) && count(v.count) && (v.count===0 ? v.median===null&&v.p90===null : v.median!==null&&v.p90!==null);
const spans = v => keys(v,['waitForYou','startToMerge','aiReview']) && Object.values(v).every(span);
const row = v => keys(v,['slug','item','title','at','outcome','sentBack'],['head']) && [v.slug,v.item,v.title,v.at].every(words) && Number.isFinite(Date.parse(v.at)) && ['merged-by-itself','merged-by-you','declined'].includes(v.outcome) && count(v.sentBack) && (!Object.hasOwn(v,'head')||words(v.head));
export function validateStatisticsReceipt(body, query) {
  if (!keys(body,['ok','home','epoch','statistics']) || body.ok!==true || !words(body.home) || !words(body.epoch) || !body.epoch) bad();
  const s=body.statistics, {days,...selection}=query;
  if (!keys(s,['days','selection','window','state','gaps','buckets','rates','denominator','spans','projects','drilldown']) || s.days!==days || !keys(s.selection,Object.keys(selection)) || Object.keys(selection).some(key=>s.selection[key]!==selection[key])) bad();
  if (!keys(s.window,['from','to','at']) || !validDay(s.window.from) || !validDay(s.window.to) || s.window.from>s.window.to || !words(s.window.at) || !Number.isFinite(Date.parse(s.window.at)) || selection.from && (selection.from<s.window.from || selection.to>s.window.to)) bad();
  if (!['ready','partial'].includes(s.state)||!Array.isArray(s.gaps)||!s.gaps.every(words)||(s.gaps.length>0)!==(s.state==='partial')) bad();
  if (!Array.isArray(s.buckets)||!s.buckets.every(dayBucket)||!s.buckets.length||s.buckets[0].day!==(selection.from??s.window.from)||s.buckets.at(-1).day!==(selection.to??s.window.to)||!selection.from&&s.buckets.length!==days) bad();
  if (s.buckets.some((b,i)=>i>0 && Date.parse(b.day)-Date.parse(s.buckets[i-1].day)!==86400000)) bad();
  if (!rates(s.rates)||!keys(s.denominator,['merged','decided','answered','byItself'])||!Object.values(s.denominator).every(count)||!(selection.from?s.spans===null:spans(s.spans))) bad();
  const total = key => s.buckets.reduce((n,d)=>n+d[key],0);
  const merged=total('mergedByItself')+total('mergedByYou'), decided=merged+total('declined'), answered=total('reviewsSafe')+total('reviewsRisky'), byItself=total('mergedByItself');
  const ratio=(n,d)=>d>0?n/d:null;
  const expectedDenominator={merged,decided,answered,byItself};
  const expectedRates={merged,byItselfShare:ratio(byItself,merged),firstPassRate:ratio(total('firstPass'),decided),sentBackPerMerged:ratio(total('sentBack'),merged),riskyShare:ratio(total('reviewsRisky'),answered),regressedShare:ratio(total('regressed'),byItself),tokensPerMerged:ratio(total('tokens'),merged)};
  if (Object.keys(expectedDenominator).some(k=>s.denominator[k]!==expectedDenominator[k]) || Object.keys(expectedRates).some(k=>s.rates[k]!==expectedRates[k])) bad();
  if (!Array.isArray(s.projects)||!s.projects.every(p=>keys(p,['slug','name','rates','spans'])&&words(p.slug)&&words(p.name)&&rates(p.rates)&&spans(p.spans))||new Set(s.projects.map(p=>p.slug)).size!==s.projects.length||selection.project&&!s.projects.some(p=>p.slug===selection.project)) bad();
  const listed=['merged','first-pass','waiting','start-to-merge'].includes(selection.chart);
  if (listed) {
    const d=s.drilldown;
    if(!keys(d,['state','expected','rows'])||!['complete','partial','unavailable'].includes(d.state)||!count(d.expected)) bad();
    const expected=selection.chart==='waiting'?total('mergedByYou')+total('declined'):selection.chart==='start-to-merge'?merged:decided;
    if(d.expected!==expected) bad();
    if(d.state==='unavailable' ? d.rows!==null : !Array.isArray(d.rows)||!d.rows.every(row)|| (d.rows.length===d.expected)!==(d.state==='complete') || d.rows.some(r=>selection.project&&r.slug!==selection.project||selection.chart==='waiting'&&r.outcome==='merged-by-itself'||selection.chart==='start-to-merge'&&r.outcome==='declined')) bad();
  } else if (s.drilldown!==null) bad();
  return body;
}

export async function runMetricsAccess(root, args, hostContext) {
  const query = parseMetricsArgs(args);
  const context = await hostContext(root);
  const body = await context.request(`/work/metrics?${new URLSearchParams(query)}`);
  return validateStatisticsReceipt(body,query);
}
