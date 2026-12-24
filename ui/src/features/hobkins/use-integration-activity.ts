import { useEffect, useState } from 'react'
import type { CommandName } from '#shared/commands/registry.ts'
import { activityRows, sourceKeys, type ActivityRow } from '@/integration/agent-activity.ts'
import { runCommand } from '@/lib/host/client.ts'
import { useHost, useHostEqual } from '@/lib/host/hooks.ts'
import { askOnce } from './page-store.ts'

const empty: readonly ActivityRow[] = []
type Sources = ReturnType<typeof sourceKeys>
const same = (a: Sources, b: Sources) => a.length === b.length && a.every(([name, rev], i) => b[i]?.[0] === name && b[i]?.[1] === rev)
interface Feed { scope: string; rows: readonly ActivityRow[] }

/** No polling and no hobkin.read invalidation. Only the affected windows reread their own feed. */
export function useIntegrationActivity(id: string) {
  const home = useHost(s => s.link === 'open' && s.snapshotReady ? s.home : null)
  const sources = useHostEqual(s => sourceKeys(id, s.reviewedScreens ?? [], s.slices, s.integrationCatalog), same)
  const scope = JSON.stringify([home, id, sources.map(([name]) => name)])
  const [feed, setFeed] = useState<Feed | null>(null)
  useEffect(() => {
    if (!home || !sources.length) return
    let current = true
    const requests = sources.map(([name, rev]) => askOnce(JSON.stringify(['activity', home, id, name, rev]), async () => {
      const response = await runCommand((name + '.agent-activity') as CommandName, { id } as never)
      return activityRows(name, id, response)
    }).catch(() => []))
    void Promise.all(requests).then(parts => {
      if (current) setFeed({ scope, rows: parts.flat().sort((a,b) => a.at - b.at) })
    })
    return () => { current = false }
  }, [home, id, sources, scope])
  return home && sources.length && feed?.scope === scope ? feed.rows : empty
}
