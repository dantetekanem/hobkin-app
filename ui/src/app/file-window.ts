import { filePath, type FileWindowReceipt, type LinkWindowReceipt } from 'hobkin/src/cli/file-window-contract.mjs'
import { reviewOfLink } from '#shared/review/ids.ts'
import { decideLink } from '@/features/viewer/catch.ts'
import { type HandoffKind, type LinkHandoff, useLinkHandoff } from '@/features/viewer/link-handoff.ts'
import { nativeDestination } from '@/features/viewer/native-link.ts'
import { useViewer } from '@/features/viewer/store.ts'
import { committedReportPage } from '@/features/reports/report-drive-binding.ts'
import { useReports } from '@/features/reports/store.ts'
import { listedAgent } from '@/features/hobkins/list.ts'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { useView } from './view-store.ts'
import type { Control, UiDriveObservation } from './ui-drive.ts'

type Usable = (node: Element | null | undefined) => node is HTMLElement
export type FileLanding = {file: FileWindowReceipt} | {link: LinkWindowReceipt} | 'pending' | 'unavailable'
const selector = 'a[data-file], [data-ui-native-destination], [data-ui-native-review], a[data-ui-native-address], button[data-ui-home-external]'
const ready = () => { const host=hostStore.getState(); return isLive(host) && host.snapshotReady && host.snapshot.connection === 'connected' }
const safe = (value: string, limit: number) => value.length > 0 && value.length <= limit && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
const addressKind = (address: string): HandoffKind | null => {
  if (!safe(address,2048)) return null
  try {
    const url=new URL(address)
    if (url.protocol==='mailto:') return 'mail'
    if (!url.hostname) return null
    if (url.protocol==='slack:') return 'slack'
    return url.protocol==='https:' || url.protocol==='http:' ? 'web' : null
  } catch { return null }
}
interface Source { kind: 'file' | HandoffKind | 'report' | 'agent'; target: string }

/** Only names matching existing native, exposed links can become navigation or a human-confirmed handoff. */
export function mountedFiles(page: Document, drawn: Usable, reachable: (node: HTMLElement) => boolean) {
  const usable = (node: Element | null | undefined): node is HTMLElement => drawn(node) && reachable(node) && !node.matches('[aria-disabled="true"], [disabled]')
  const anchors = (before: UiDriveObservation) => {
    if (!before.visible || !before.owner || before.overlay || before.overlayStack?.length || before.surface || !ready()) return []
    const primary=before.owner as HTMLElement, chat=page.querySelector('[data-chat-side]')
    return [...new Set([...primary.querySelectorAll<HTMLElement>(selector), ...(chat?.querySelectorAll<HTMLElement>(selector) ?? [])])].filter(usable)
  }
  const environment = () => ({inMacWindow: Boolean(page.defaultView && '__TAURI_INTERNALS__' in page.defaultView),hasHost:ready()})
  const pathOf = (node: HTMLElement) => { const path=node.getAttribute('data-file'); return filePath(path) && node.getAttribute('href')==='#' ? path : null }
  const describe = (node: HTMLElement, system=false): Source | null => {
    const path=pathOf(node)
    if (path) {
      const decision=decideLink({file:path,href:'#',meta:system},environment())
      // UI Drive keeps its preview (or explicit, human-confirmed system open). Only the real click opens HTML directly.
      return {kind:decision==='chrome'?'chrome':decision==='app'||(decision==='browser'&&system)?'system-file':'file',target:path}
    }
    const named=nativeDestination(node)
    if (named && node.getAttribute('data-ui-native-destination')===named.kind && safe(named.id,256)) return {kind:named.kind,target:named.id}
    if (node.hasAttribute('data-ui-native-review')) {
      const id=reviewOfLink(`#review/${node.getAttribute('data-review-id') ?? ''}`)
      if (id && safe(id,256)) return {kind:'review',target:id}
    }
    const homeAddress=node.getAttribute('data-ui-home-external')
    if (homeAddress && safe(homeAddress,2048) && !/[\\\s]/.test(homeAddress)) {
      try { const url=new URL(homeAddress); if (url.protocol==='https:' && url.hostname && !url.username && !url.password) return {kind:'web',target:homeAddress} } catch { /* Not an offered web address. */ }
    }
    const address=node.getAttribute('href')
    if (node.hasAttribute('data-ui-native-address') && address && decideLink({href:address,file:null},environment())==='system') {
      const kind=addressKind(address)
      if (kind) return {kind,target:address}
    }
    return null
  }
  const keyOf = ({kind,target}: Source) => `${kind}:${target}`
  const labelOf = ({kind,target}: Source) => {
    if (kind==='web') return `Web link (${new URL(target).hostname})`.slice(0,128)
    if (kind==='mail' || kind==='slack') return kind==='mail'?'Mail link':'Slack link'
    return target.length<=128 ? target : `Link: ${Array.from(target).slice(-110).join('')}`.slice(0,128)
  }
  function inspect(before: UiDriveObservation): UiDriveObservation {
    const controls:Control[]=[]
    for (const node of anchors(before)) {
      const source=describe(node)
      if (!source) continue
      controls.push({key:keyOf(source),owner:node,role:source.kind==='file'?'file-link':'native-link',label:labelOf(source),disabled:false,gestures:['click']})
    }
    return {...before,controls:[...before.controls,...controls]}
  }
  interface Return { source: Source; node: HTMLElement; owner: object; route: string | undefined; epoch: number; home: string | null; generation?: number; handoff?: LinkHandoff }
  let returnTo: Return | undefined
  const routeOf = () => { const view=useView.getState();return view.screen==='agent'?`agent:${view.openAgent}`:view.screen==='project'?`project:${view.project}`:view.screen }
  const makeReturn = (before:UiDriveObservation,node:HTMLElement,source:Source):Return => { const host=hostStore.getState();return {source,node,owner:before.owner!,route:before.routeKey,epoch:host.epoch,home:host.home} }
  const valid = (source:Return) => {
    const host=hostStore.getState(), current=describe(source.node,source.source.kind==='system-file')
    return ready() && routeOf()===source.route && host.epoch===source.epoch && host.home===source.home && source.node.isConnected && current && keyOf(current)===keyOf(source.source) && (source.generation===undefined || useViewer.getState().generation===source.generation)
  }
  const validSource = (next:UiDriveObservation) => returnTo && next.visible && next.routeKey===returnTo.route && valid(returnTo)
  const soleDialog = (selector:string) => {
    const sheets=[...page.querySelectorAll<HTMLElement>(selector)].filter(drawn), dialogs=[...page.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"], dialog[open]')].filter(drawn)
    return sheets.length===1 && dialogs.length===1 && sheets[0]===dialogs[0]?sheets[0]:undefined
  }
  const currentSheet = () => { const node=soleDialog('[data-ui-file-viewer]');return node?.getAttribute('data-ui-file-generation')===String(useViewer.getState().generation)?node:undefined }
  const currentHandoff = (request:LinkHandoff) => { const node=soleDialog('[data-ui-link-handoff]');return node?.getAttribute('data-ui-link-handoff')===request.kind && node.getAttribute('data-ui-link-target')===request.target }
  const sole = (view:UiDriveObservation) => view.overlay==='dialog' && view.overlayStack?.length===1 && view.overlayStack[0]==='dialog'
  const reveal = ({kind,target}:Source) => ['web','mail','slack'].includes(kind)?null:target
  function handoff(before:UiDriveObservation,node:HTMLElement,source:Source & {kind:HandoffKind},ref:string|null,mayAct:()=>boolean) {
    const origin=makeReturn(before,node,source)
    const request:LinkHandoff={kind:source.kind,target:source.target,current:()=>Boolean(valid(origin) && page.visibilityState==='visible' && currentHandoff(request)),returnFocus:()=>{if(valid(origin)) requestAnimationFrame(()=>{if (valid(origin) && usable(node)) node.focus({preventScroll:true})})}}
    origin.handoff=request;returnTo=origin
    useLinkHandoff.getState().show(request)
    return (next:UiDriveObservation):FileLanding => {
      if (!mayAct() || !validSource(next) || useLinkHandoff.getState().request!==request) return 'unavailable'
      if (!sole(next) || !currentHandoff(request)) return 'pending'
      return {link:{kind:request.kind,target:reveal(source),status:'handoff',ref}}
    }
  }
  function navigate(before:UiDriveObservation,node:HTMLElement,source:Source,ref:string,mayAct:()=>boolean) {
    const named=nativeDestination(node), host=hostStore.getState(), kind=source.kind
    if (!named || (kind!=='report' && kind!=='agent')) return
    const admitted=()=> { const snapshot=hostStore.getState().snapshot; return kind==='agent'?Boolean(listedAgent(snapshot,source.target)) : !useReports.getState().sample && useReports.getState().inbox.reports.some(report=>report.id===source.target) && Array.isArray(snapshot.reports) && snapshot.reports.some(report=>report?.id===source.target) }
    if (!admitted() || !mayAct() || (kind==='report' && before.screen!=='reports')) return
    named.open(node)
    return (next:UiDriveObservation):FileLanding => {
      const now=hostStore.getState()
      if (!mayAct() || !ready() || now.epoch!==host.epoch || now.home!==host.home || !admitted()) return 'unavailable'
      if (!next.visible || next.overlay || next.overlayStack?.length || !next.owner) return 'pending'
      if (kind==='agent') {
        if (next.screen!=='agent' || next.routeKey!==`agent:${source.target}` || next.selection!==`agent:${source.target}` || useView.getState().openAgent!==source.target) return 'pending'
      } else {
        if (next.screen!=='reports' || next.owner!==before.owner || next.selection!==`reports:${source.target}` || useReports.getState().openId!==source.target) return 'pending'
        const pages=[...(next.owner as HTMLElement).querySelectorAll<HTMLElement>('[data-report-drive-page]')].filter(drawn)
        if (pages.length!==1 || committedReportPage(pages[0]!)?.report.id!==source.target) return 'pending'
      }
      return {link:{kind,target:source.target,status:'landed',ref}}
    }
  }
  function open(before:UiDriveObservation, path:string|null, ref:string|null, control:Control|undefined, mayAct:()=>boolean, system=false) {
    const nodes=anchors(before)
    const node=control?nodes.find(node=>node===control.owner):nodes.find(node=>pathOf(node)===path)
    if (!node || !mayAct() || useViewer.getState().open || useLinkHandoff.getState().request) return
    const source=describe(node,system)
    if (!source || (control && keyOf(source)!==control.key) || (path!==null && source.target!==path)) return
    if (source.kind==='report' || source.kind==='agent') return ref?navigate(before,node,source,ref,mayAct):undefined
    if (source.kind!=='file') return handoff(before,node,source as Source & {kind:HandoffKind},ref,mayAct)
    const origin=makeReturn(before,node,source), wanted=source.target
    useViewer.getState().openFile(wanted)
    origin.generation=useViewer.getState().generation;returnTo=origin
    return (next:UiDriveObservation):FileLanding => {
      if (!validSource(next) || !mayAct() || useViewer.getState().path!==wanted || !useViewer.getState().open) return 'unavailable'
      const sheet=currentSheet()
      if (!sheet || !sole(next)) return 'pending'
      if (sheet.getAttribute('data-ui-file-viewer')!==wanted) return 'unavailable'
      const marker=sheet.querySelector('[data-ui-file-status]')
      if (!drawn(marker)) return 'pending'
      const status=marker.getAttribute('data-ui-file-status')
      return status==='text'||status==='image'||status==='refused'||status==='broken'?{file:{path:wanted,status,ref}}:'pending'
    }
  }
  const owns = (before:UiDriveObservation) => Boolean(returnTo && validSource(before) && sole(before) && (returnTo.handoff?useLinkHandoff.getState().request===returnTo.handoff && currentHandoff(returnTo.handoff):useViewer.getState().open && useViewer.getState().path===returnTo.source.target && currentSheet()?.getAttribute('data-ui-file-viewer')===returnTo.source.target))
  function close(before:UiDriveObservation,mayAct:()=>boolean) {
    if (!owns(before) || !mayAct() || !returnTo) return
    const origin=returnTo
    if (origin.handoff) useLinkHandoff.getState().dismiss(origin.handoff)
    else useViewer.getState().closeViewer()
    return (next:UiDriveObservation):FileLanding => {
      if (!validSource(next) || !mayAct() || useViewer.getState().open || useLinkHandoff.getState().request) return 'unavailable'
      if (next.overlay || next.overlayStack?.length) return 'pending'
      if (next.owner!==origin.owner || !usable(origin.node)) return 'unavailable'
      if (page.activeElement!==origin.node) origin.node.focus({preventScroll:true})
      if (page.activeElement!==origin.node) return 'pending'
      returnTo=undefined
      return origin.handoff?{link:{kind:origin.handoff.kind,target:reveal(origin.source),status:'closed',ref:null}}:{file:{path:origin.source.target,status:'closed',ref:null}}
    }
  }
  return {inspect,open,owns,close}
}
