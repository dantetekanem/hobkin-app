/**
 * The keys of the work Hobkin files to make a project better by itself (106-self-improvement): its readiness work and what that work's record
 * filed (049-yolo-mode), the areas of its safety net (099-safety-work), and what raises the ratings its reviews keep giving. Only Hobkin files
 * them. They sit in a module of their own, with nothing imported, so the store, the queue and YOLO mode can all read them.
 */

export const READY_KEY = 'yolo:ready';
export const PULL_KEY = 'yolo:pr:';
export const RAISE_KEY = 'yolo:raise:';
export const SAFETY_KEY = 'safety:tests:';

// Every key that starts with one of these is Hobkin's own to file, so no run can name its work the project's improvement work.
const OWN = ['yolo:', 'safety:'];

/** Whether a key is one only Hobkin files. */
export const isHobkinsKey = key => OWN.some(own => String(key ?? '').startsWith(own));

/** Whether a key names work that gets a project to land its changes by itself: its readiness, a part of it, or a raise. */
export const unblocksLanding = key => {
  const named = String(key ?? '');
  return named === READY_KEY || [PULL_KEY, RAISE_KEY].some(own => named.startsWith(own));
};

/** Whether a key names work Hobkin filed to raise the project itself: what gets it to land its changes, or an area of its safety net. */
export const isImprovementKey = key => unblocksLanding(key) || String(key ?? '').startsWith(SAFETY_KEY);
