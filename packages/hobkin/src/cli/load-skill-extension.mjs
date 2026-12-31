// Only Pi imports this entry. Its extension loader aliases the static import to the running Pi.
import * as sdk from '@earendil-works/pi-coding-agent';
import loadSkill, { createLoadSkillTool as createTool } from './load-skill.mjs';

export { LOAD_SKILL, loadSkillExtension } from './load-skill.mjs';
export const createLoadSkillTool = offeredSkills => createTool(offeredSkills, sdk);
export default pi => loadSkill(pi, sdk);
