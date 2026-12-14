import type { ReviewJourneyAction, ReviewJourneyReceipt } from './review-journey-contract.mjs'
import type { SkillsDriveAction, SkillsDriveReceipt } from './skills-drive-contract.mjs'

export type CatalogRead = Extract<ReviewJourneyAction, {op:'list'|'show'}>
  | Extract<SkillsDriveAction, {op:'list'|'search'|'show'|'refresh'}>
export type CatalogView = {reviewJourney: ReviewJourneyReceipt} | {skillsDrive: SkillsDriveReceipt}

export function isCatalogRead(action: {kind: string; op?: unknown}): action is CatalogRead
export function matchesCatalogRead(action: CatalogRead, view: unknown): boolean
