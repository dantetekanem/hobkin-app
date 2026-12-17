import { bookkeepingFileTarget } from './bookkeeping-files.mjs';
import { checkMemoryTarget, isWorkCheckId } from './checks.mjs';
import { paths, prFile } from './work/store.mjs';

const slugPattern = /^[a-z0-9-]{1,60}$/;
const itemPattern = /^[0-9a-f]{6}$/;

function workSchedule({ slug, lane }) {
  if (lane === 'discover' && slug === undefined) return 'work.discover';
  if (typeof slug === 'string' && slugPattern.test(slug) && (lane === 'look' || lane === 'do')) return `work.${slug}.${lane}`;
}

/** Only the runtime's admitted request selects files; a tool path can only match a selected file. */
export function runBookkeepingTarget(root, tracked, request) {
  const { work, scheduleId } = tracked;
  if (work) {
    if (!isWorkCheckId(scheduleId) || workSchedule(work) !== scheduleId || request.purpose !== `work-${work.lane}`) return;
    const targets = [checkMemoryTarget(root, scheduleId)];
    if (work.lane !== 'discover') {
      const project = paths(root, work.slug);
      if (work.writesProjectNotes === true) targets.push(bookkeepingFileTarget(root, project.project));
      if (work.lane === 'look' && work.writesRunGuide === true) targets.push(bookkeepingFileTarget(root, project.runGuide));
      // WorkDirector supplies a description only for branch work, including a PR fix on the branch it was assigned.
      if (work.lane === 'do' && typeof work.item === 'string' && itemPattern.test(work.item)
        && typeof work.descriptionItem === 'string' && itemPattern.test(work.descriptionItem)) {
        targets.push(bookkeepingFileTarget(root, prFile(root, work.slug, work.descriptionItem)));
      }
    }
    const selected = targets.filter(Boolean);
    if (selected.length) return path => selected.some(target => target(path));
    return;
  }
  if (request.quietCheck === true && typeof tracked.definition === 'string' && !isWorkCheckId(scheduleId)) {
    return checkMemoryTarget(root, scheduleId);
  }
}
