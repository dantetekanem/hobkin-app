import { matchesReviewQueue } from './review-journey-contract.mjs';
import { matchesSkillsReceipt } from './skills-drive-contract.mjs';

// Classify the parsed action, not the caller. Jobs, shells and old window requests all use these verbs.
export function isCatalogRead(action) {
  return action.kind === 'review-journey' && ['list', 'show'].includes(action.op)
    || action.kind === 'skills-drive' && ['list', 'search', 'show', 'refresh'].includes(action.op);
}

export function matchesCatalogRead(action, view) {
  if (!isCatalogRead(action) || !view || typeof view !== 'object' || Object.keys(view).length !== 1) return false;
  return action.kind === 'review-journey'
    ? matchesReviewQueue(action, view.reviewJourney)
    : matchesSkillsReceipt(action, view.skillsDrive);
}
