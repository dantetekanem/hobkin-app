import type { SkillFile, SkillsState } from '#shared/pi-resources/wire.ts'
import type { SkillsDriveAction, SkillsDriveReceipt } from 'hobkin/src/cli/skills-drive-contract.mjs'
import { matching } from './groups.ts'

/** Shared bounds for the live catalog and explicit window handoffs. Never load or execute a skill. */
export function skillReceipt(action: SkillsDriveAction, live: SkillsState, detail: SkillFile | null, filter = ''): SkillsDriveReceipt | undefined {
  if (live.error || !live.settings || !live.readAt) return
  const query = action.op === 'search' ? action.query : null
  const selected = 'path' in action ? action.path : null
  const rows = selected ? live.skills.filter(skill => skill.path === selected) : matching(live.skills, query ?? filter)
  const entries: SkillsDriveReceipt['entries'] = []
  let size = 0
  for (const item of rows) {
    if (!item.version) return
    const entry = { ...item, version: item.version, name: item.name.slice(0, 256), description: item.description.slice(0, 2048), problem: item.problem?.slice(0, 2048) ?? null }
    size += JSON.stringify(entry).length * 3
    if (size > 32000 || entries.length === 100) break
    entries.push(entry)
  }
  if (selected && (rows.length !== 1 || entries.length !== 1)) return
  const file = detail && { ...detail, name: detail.name.slice(0, 256), description: detail.description.slice(0, 2048),
    body: detail.body.slice(0, 8192), cut: detail.cut || detail.body.length > 8192 }
  const status = action.op === 'ask' ? 'unsent' : action.op === 'enable' || action.op === 'disable' ? 'awaiting-user' : 'observed'
  return { op: action.op, query, selected, entries, more: rows.length > entries.length, file, status,
    reloadRequired: status === 'awaiting-user', persisted: false, settings: live.settings, readAt: live.readAt,
    problems: live.problems.slice(0, 10).map(problem => problem.slice(0, 512)) }
}
