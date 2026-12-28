import { answersOf, type WaitingRow } from './items.ts'
import { canDismiss } from './dismiss.ts'
import { localTestGuides } from './test-locally.ts'
import { decisionBrief } from './brief.ts'
import { itemContext } from './context.ts'
import { finishedReviewId } from '../review/entry.ts'
import type { ActionWindowRow } from 'hobkin/src/cli/action-window-contract.mjs'

/** The same answer and dismissal affordances that native Actions renders. No command or selector supplied by a row. */
export function inspectActionRow(row:WaitingRow): ActionWindowRow | null {
  const answer = row.answers
  if (!answer || answer.by === 'work') return null
  const offer = answersOf(row, false)
  const to=row.item?.answerTo
  const references:Record<string,string>={}
  for(const field of ['kind','id','slug','item','head','file'])if(typeof to?.[field]==='string')references[field]=to[field] as string
  if(answer.by==='proposal')references.slug=answer.slug
  if(answer.by==='learning')references.id=answer.id
  const review=row.branch&&typeof to?.slug==='string'&&typeof to.item==='string'?finishedReviewId({slug:to.slug,item:to.item},true):null
  if(review)references.review=review
  const change=itemContext(row.item?.workContext,to?.slug,row.links)?.change
  const links=change?.url?[{label:change.label,url:change.url},...row.links.filter(link=>link.url!==change.url)]:row.links
  const detail = row.item?.evidenceReview && row.changed ? row.changed : row.item?.tldr ?? row.question.tldr ?? ''
  return {id:row.id, kind:row.kind, source:answer.by, target:answer.by === 'decision' ? answer.id : answer.cardId,
    status:'waiting',title:decisionBrief(row).call,from:row.question.from,question:row.item?.question??row.question.question,detail,references,review:Boolean(review),links:links.map(({label,url})=>({label,url})),choices:offer.choices.map(({value,label})=>({value,label})),typed:offer.words,dismiss:canDismiss(row),localTest:Boolean(localTestGuides(row.item?.answerTo)),discuss:true}
}
