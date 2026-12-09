import { useId, useState, type ReactNode } from 'react'
import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip'
import { Tooltip } from '@/components/ui/tooltip.tsx'
import { nativeMenuRef } from './native-menu-evidence.ts'

/** An existing ellipsis trigger opens its actual native dropdown; its choices remain separate. */
export const nativeEllipsis = (id:string,label:string,version?:string) => ({
  'data-native-menu-trigger':id,'data-native-menu-method':'ellipsis','data-native-menu-label':label,
  ref:nativeMenuRef({kind:'trigger',id,label,method:'ellipsis',version}),
})
export const nativePopup = (id:string) => ({'data-native-menu-popup':id,ref:nativeMenuRef({kind:'popup',id})})
export const nativeItem = (key:string,label:string,policy?:'choose'|'handoff'|'submenu',version='',draft?:string,target?:string) => ({
  'data-native-menu-item':key,'data-native-menu-label':label,'data-native-menu-policy':policy,
  ref:nativeMenuRef({kind:'item',key,label,policy,version,draft,target}),
})

const statusProps = (id:string,label:string,version:string,handle:TooltipPrimitive.Handle<unknown>) => ({
  trigger: {
    id,handle,'data-native-menu-trigger':id,'data-native-menu-label':label,'data-native-menu-method':'status',
    ref:nativeMenuRef({kind:'trigger',id,label,version,method:'status',open:()=>handle.open(id),close:()=>handle.close()}),
  },
  popup: {...nativePopup(id),'data-ui-drive-overlay':'menu' as const},
})
export type NativeStatusProps = {trigger?:ReturnType<typeof statusProps>['trigger'];popup?:ReturnType<typeof statusProps>['popup']}

/** Keep the existing hover tooltip, including its trigger and status-card contents. The Base UI handle lets
 * the viewer open the same rendered popup without pressing the tab (which would change pages). */
export function NativeStatusTooltip({label,version,enabled,children}:{label:string;version:string;enabled:boolean;children:(props:NativeStatusProps)=>ReactNode}) {
  const id=useId()
  const [handle]=useState(()=>TooltipPrimitive.createHandle())
  return <Tooltip handle={handle}>{children(enabled?statusProps(id,label,version,handle):{})}</Tooltip>
}
