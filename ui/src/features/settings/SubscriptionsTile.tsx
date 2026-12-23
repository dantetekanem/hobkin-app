import { CLAUDE_CODE_INSTALL_URL } from '#shared/protocol/claude-code.ts'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button.tsx'
import { runCommand } from '@/lib/host/client.ts'
import { useHost, useModels } from '@/lib/host/hooks.ts'
import { useAntigravity, useReadAntigravity } from './antigravity-store.ts'
import { useClaudeCode, useReadClaudeCode } from './claude-code-store.ts'
import { Tile } from './SettingsScreen.tsx'
import { useSettingsNav } from './settings-nav-store.ts'
import { sameReadingHost, useCommittedReading } from './readings-owner.ts'
import { observedPlan, type PiRoutes, type AvailabilityReading } from 'hobkin/src/cli/readings-settings-contract.mjs'
import type { ProviderAccess } from '#shared/protocol/models.ts'
import { subscriptionRows, subscriptionsValue } from './subscriptions.ts'

/** Every way Pi reaches a model provider, Claude Code, and Antigravity, with how each is connected. */
export function SubscriptionsTile() {
  const [expanded, setExpanded] = useState(false)
  const autoExpand = useSettingsNav((state) => state.expandSubscriptions)
  const shown = expanded || autoExpand
  const { providers, sample } = useModels()
  const claude = useReadClaudeCode()
  const antigravity = useReadAntigravity()
  const claudeSource = useClaudeCode(state => state.observedStatus)
  const antigravitySource = useAntigravity(state => state.observedStatus)
  const host = useHost(state => state)
  const owner = useRef<HTMLSpanElement>(null)
  useCommittedReading(owner, host, {kind:'subscriptions',value:{
    expanded, pi:!sample && host.models ? connectedRoutes(host.models.providers) : null,
    claude:claudeSource && sameReadingHost(claudeSource.host, host) ? availability(claudeSource.status) : null,
    antigravity:antigravitySource && sameReadingHost(antigravitySource.host, host) ? availability(antigravitySource.status) : null,
  }})
  const rows = subscriptionRows(providers, claude, antigravity)
  const value = sample ? 'Sample values' : subscriptionsValue(rows)

  return (
    <Tile name="Subscriptions" value={
      <span ref={owner} data-readings-subscriptions="" className="inline-flex items-center gap-1">
        <span>{value}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          data-stop=""
          data-readings-subscriptions-toggle=""
          aria-expanded={shown}
          aria-controls="subscriptions-details"
          aria-label={`${shown ? 'Hide' : 'Show'} subscription details`}
          onClick={() => setExpanded((was) => !was)}
          className="text-muted-foreground"
        >
          {shown ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
        </Button>
      </span>
    } className="col-span-6 @max-[820px]:col-span-2">
      <div id="subscriptions-details">
        {shown ? (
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

/** Summaries expose connection routes, not provider account identifiers, labels or credentials. */
function connectedRoutes(providers: readonly ProviderAccess[]): PiRoutes {
  const result: PiRoutes = {subscription:0,'sign-in':0,key:0,environment:0,cloud:0,launcher:0,connected:0}
  for (const provider of providers) {
    if (!provider.connected) continue
    const route = provider.connectedBy ?? (provider.signIn ? 'sign-in' : provider.apiKey ? 'key' : provider.cloud ? 'cloud' : 'connected')
    result[route === 'sign-in' && provider.signIn?.subscription ? 'subscription' : route]++
  }
  return result
}
const remaining = (fraction:number) => Math.round(Math.max(0,Math.min(1,fraction))*100)
function quotaWindow(value:string): number|null {
  const parts = /^(\d{1,3})(m|h|d)$/.exec(value)
  return parts ? Number(parts[1]) * (parts[2]==='m'?60:parts[2]==='h'?3600:86400) : null
}
function availability(status: {installed:boolean; signedIn:boolean|null; plan:string|null; authMethod?:string|null; quota?:readonly {buckets:readonly {remainingFraction:number;window:string;resetTime:string|null}[]}[]}): AvailabilityReading {
  const limits = status.quota?.flatMap(group => group.buckets.filter(bucket => Number.isFinite(bucket.remainingFraction)).map(bucket => {
    const reset = bucket.resetTime ? Date.parse(bucket.resetTime) : NaN
    return {windowSeconds:quotaWindow(bucket.window),remainingPercent:remaining(bucket.remainingFraction),resetsAt:Number.isFinite(reset)&&reset>0?reset:null}
  })) ?? []
  const route = status.authMethod==='api_key'?'key':status.signedIn===true?'sign-in':null
  return {installed:status.installed,signedIn:status.signedIn,plan:observedPlan(status.plan),route,
    limits:limits.length?limits.slice(0,100):null,remainingPercent:limits.length?limits.reduce((min,l)=>Math.min(min,l.remainingPercent),100):null}
}
