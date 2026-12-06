import { CLAUDE_CODE_INSTALL_URL } from '#shared/protocol/claude-code.ts'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button.tsx'
import { runCommand } from '@/lib/host/client.ts'
import { useModels } from '@/lib/host/hooks.ts'
import { useReadAntigravity } from './antigravity-store.ts'
import { useReadClaudeCode } from './claude-code-store.ts'
import { Tile } from './SettingsScreen.tsx'
import { subscriptionRows, subscriptionsValue } from './subscriptions.ts'

/** Every way Pi reaches a model provider, Claude Code, and Antigravity, with how each is connected. */
export function SubscriptionsTile() {
  const [expanded, setExpanded] = useState(false)
  const { providers, sample } = useModels()
  const claude = useReadClaudeCode()
  const antigravity = useReadAntigravity()
  const rows = subscriptionRows(providers, claude, antigravity)
  const value = sample ? 'Sample values' : subscriptionsValue(rows)

  return (
    <Tile name="Subscriptions" value={
      <span className="inline-flex items-center gap-1">
        <span>{value}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          data-stop=""
          aria-expanded={expanded}
          aria-controls="subscriptions-details"
          aria-label={`${expanded ? 'Hide' : 'Show'} subscription details`}
          onClick={() => setExpanded((was) => !was)}
          className="text-muted-foreground"
        >
          {expanded ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
        </Button>
      </span>
    } className="col-span-6 @max-[820px]:col-span-2">
      <div id="subscriptions-details">
        {expanded ? (
          <ul className="flex flex-col gap-1.5">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-2xl bg-surface px-4 py-2.5">
                <span className="text-[14px] font-medium">{row.name}</span>
                <span className="flex items-center gap-3 text-[13px] text-muted-foreground">
                  <span>
                    {row.how}
                    {row.note ? `. ${row.note}` : ''}
                  </span>
                  {row.install ? (
                    <Button variant="outline" size="sm" data-stop="" onClick={() => openInstallPage(row.installUrl ?? CLAUDE_CODE_INSTALL_URL)}>
                      {row.installLabel ?? 'Get Claude Code'}
                    </Button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Tile>
  )
}

/** Opens the CLI's install page in the browser. */
function openInstallPage(url: string) {
  void runCommand('system.open', { url }).catch(() => {})
}
