import type { BriefingReceipt } from 'hobkin/src/cli/report-briefing-contract.mjs'
import type { Fresh, OutcomeDay, SourceAttention } from './briefing.ts'
import type { Summary } from './inbox.ts'
import { TONE_NAME } from './Tone.tsx'
import { clockTime, dayLabel } from './time.ts'

export const MOST_SOURCES = 5
export const MOST_AGENTS = 3

export function headline({ unread, worst, worstCount }: Summary): string {
  if (unread === 0) return 'Everything is read'
  if (worst === 'critical' || worst === 'blocked') return unread === 1 ? `1 unread, and it is ${worst}` : `${unread} unread, ${worstCount} ${worst}`
  return unread === 1 ? '1 unread report' : `${unread} unread`
}

export const lastLookWords = (since: number, now: number) => {
  const day = dayLabel(since, now)
  return `${day === 'Today' ? '' : `${day === 'Yesterday' ? 'yesterday' : day} `}at ${clockTime(since)}`
}

export function attentionWords({ unread, worst, worstCount }: SourceAttention): string {
  if (worst === 'plain') return `${unread} unread`
  const tone = `${worstCount} ${TONE_NAME[worst].toLowerCase()}`
  return unread === worstCount ? tone : `${unread} unread · ${tone}`
}

export function dayWords(day: OutcomeDay): string {
  const parts = ([[day.completed, 'completed'], [day.failed, 'failed'], [day.stopped, 'stopped']] as const).filter(([count]) => count > 0)
  return `${day.label}: ${parts.length ? parts.map(([count, word]) => `${count} ${word}`).join(', ') : 'no runs'}`
}

/** The exact presentation shared by the rendered Briefing and its committed inspection. */
export function briefingReceipt({summary,fresh,sources,days,now,offered,actionItems,agents,held}: {
  summary:Summary; fresh:Fresh|null; sources:SourceAttention[]; days:OutcomeDay[]; now:number; offered:boolean;
  actionItems:number; agents:readonly {id:string;title:string;doing:string}[]; held:readonly {routine:{id:string;title:string};hold?:{reason:string}|null}[];
}): BriefingReceipt {
    const report = (id:string|null) => id ? {kind:'report' as const,id} : null
    return {
      headline:headline(summary),
      sinceLastLook:fresh ? {label:'Since last look',detail:fresh.count ? `${fresh.count} new since you last looked ${lastLookWords(fresh.since,now)}` : `Nothing new since you last looked ${lastLookWords(fresh.since,now)}.`,destination:report(fresh.count ? fresh.openId : null)} : null,
      attention:sources.slice(0,MOST_SOURCES).map(source=>({label:source.label,detail:attentionWords(source),destination:report(source.openId)})),
      attentionMore:Math.max(0,sources.length-MOST_SOURCES),
      days:days.map(day=>({label:day.label,detail:dayWords(day),destination:report(day.openId)})),
      now:[{label:'Action Items',detail:actionItems===0 ? 'nothing waiting' : `${actionItems} waiting`,destination:{kind:'screen',id:'actions'}},
        ...agents.slice(0,MOST_AGENTS).map(agent=>({label:agent.title,detail:agent.doing,destination:{kind:'agent' as const,id:agent.id}})),
        ...held.map(({routine,hold})=>({label:routine.title,detail:`held: ${hold!.reason}`,destination:{kind:'routine' as const,id:routine.id}}))],
      agentsMore:Math.max(0,agents.length-MOST_AGENTS),catchUpOffered:offered,
    }
}
