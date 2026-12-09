import type { ChatDraftMetadata, ChatWindowAction, ChatWindowReceipt, TranscriptControl, TranscriptRow } from 'hobkin/src/cli/chat-window-contract.mjs'
import { chatCommand } from 'hobkin/src/cli/chat-window-contract.mjs'
import type { ExperimentReceipt } from 'hobkin/src/cli/experiment-start-contract.mjs'
import { experimentForms } from '@/features/autoresearch/experiment-window.ts'
import type { SlashCommand } from '#shared/protocol/slash.ts'
import { HOBKIN_MESSAGE_MAX } from '#shared/protocol/hobkins.ts'
import { hostStore } from '@/lib/host/client.ts'
import { isAgentRun } from '@/lib/host/frame.ts'
import { isLive } from '@/lib/host/state.ts'
import { useChat } from '@/features/chat/chat-store.ts'
import { useAgentPrompt } from '@/features/chat/prompt-target.ts'
import { slashList } from '@/features/chat/slash.ts'
import { executionTargets } from '@/features/work/actions.ts'
import { agentDraftOf, changeAgentDraft } from '@/features/work/use-agent-draft.ts'
import { useAgentImages } from '@/features/work/agent-images.ts'
import { dropQuote, quotesOf, useQuotes } from '@/features/selection/quotes.ts'
import { useReportReply } from '@/features/reports/reply.ts'
import { currentMemoryLine, memoryLineOffers, type MemoryLineOffer } from '@/features/memory/memory-line-offer.ts'
import { petOffers, type PetOffer } from '@/avatar/pet-offer.ts'
import type { UiDriveObservation } from './ui-drive.ts'

/** Only non-executing native slash methods are exposed to the local window driver. */
export type ChatSlashLens = { commands(): readonly SlashCommand[] | null; completes(name:string):boolean; cancel():boolean; reach?(name:string):boolean }
export const agentSlashLenses = new WeakMap<Element,ChatSlashLens>()
export const selectionComments = new WeakMap<Element,{id:string;target:string;add():boolean}>()
export const compactTarget = (target:string) => target==='main:main' ? 'main' : target.startsWith('durable:') ? `hobkin:${target.slice(8)}` : target.slice(4)
const MAX = 32 * 1024

export function mountedChat(page:Document, drawn:(element:Element|null)=>boolean, reachable:(element:HTMLElement)=>boolean) {
  const transcriptRefs = new WeakMap<Element,{ref:string;row:Element;rowId:string;target:string;seat:string;kind:TranscriptControl['kind'];offer?:PetOffer;memory?:MemoryLineOffer}>()
  return (action:ChatWindowAction, before:UiDriveObservation, mayAct:()=>boolean) => {
    const source = hostStore.getState()
    if (!isLive(source) || !source.snapshotReady || source.snapshot.connection !== 'connected' || !mayAct()) return undefined
    const target=action.target, agent=compactTarget(target), main=target==='main:main'
    const ownerCurrent = () => {
      const now=hostStore.getState()
      return isLive(now) && now.snapshotReady && now.snapshot.connection==='connected' && now.home===source.home && now.epoch===source.epoch
    }
    const sameSource = () => mayAct() && ownerCurrent()
    const entitlement = () => {
      if(main)return {exists:true,writable:true}
      const snapshot=hostStore.getState().snapshot
      if(target.startsWith('durable:')) {const matches=(snapshot.hobkins??[]).filter(row=>row.id===target.slice(8));return {exists:matches.length===1,writable:matches.length===1}}
      const matches=(snapshot.runs??[]).filter(row=>String(row.id)===agent&&isAgentRun(row,true));return {exists:matches.length===1,writable:matches.length===1&&isAgentRun(matches[0]!)}
    }
    const visible = (selector:string) => [...page.querySelectorAll<HTMLElement>(selector)].filter(drawn)
    const exact = (selector:string,attr:string,value:string) => visible(selector).filter(node=>node.getAttribute(attr)===value)
    const locate = (next:UiDriveObservation) => {
      if (!sameSource() || !next.visible || next.owner!==before.owner || next.routeKey!==before.routeKey || next.surface || next.overlayStack?.length) return null
      const rights=entitlement();if(!rights.exists)return null
      const prompts=visible('[data-chat-prompt-target]'), dialogs=visible('[role="dialog"], [role="alertdialog"], dialog[open]')
      const groups=visible('[role="menu"], [role="listbox"]')
      if (prompts.length) {
        const prompt=prompts[0]!
        if (prompts.length!==1 || prompt.getAttribute('data-chat-prompt-target')!==target || dialogs.length!==1 || dialogs[0]!==prompt || next.overlay!=='dialog' || groups.some(node=>!prompt.contains(node)&&!node.matches('[data-agents-dock]'))) return null
        return {node:prompt, editor:true, writable:rights.writable&&prompt.getAttribute('data-chat-prompt-leaving')!=='true', slash: null as HTMLElement|null}
      }
      const input=exact('[data-chat-draft-target]','data-chat-draft-target',target)
      if (input.length!==1 || dialogs.length || !reachable(input[0]!)) return null
      const lists=exact('[data-chat-slash-owner]','data-chat-slash-owner',target)
      if (lists.length>1 || groups.some(node=>node!==lists[0] && !node.matches('[data-agents-dock]')) || (next.overlay!==null && (next.overlay!=='menu'||lists.length!==1))) return null
      return {node:input[0]!, editor:false,writable:rights.writable&&input[0]!.getAttribute('data-chat-draft-writable')==='true'&&!input[0]!.matches(':disabled, [readonly], [aria-disabled="true"]'), slash:lists[0]??null}
    }
    const transcript = () => {
      const roots=exact('[data-chat-transcript-target]','data-chat-transcript-target',target)
      if(roots.length!==1)return null
      const rows=exact('[data-chat-message-id]','data-chat-message-target',target).filter(node=>roots[0]!.contains(node))
      const result:{row:TranscriptRow;nodes:Map<string,HTMLElement>}[]=[]
      const seat=`${source.home}:${source.epoch}`
      let total=0
      if(rows.length>128)return null
      for(const node of rows) {
        const id=node.getAttribute('data-chat-message-id'); if(!id||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id))continue
        const nodes=new Map<string,HTMLElement>(), controls:TranscriptControl[]=[]
        const memoryRow=node.hasAttribute('data-chat-memory-row')
        if(memoryRow&&(!main||rows.filter(row=>row.getAttribute('data-chat-message-id')===id).length!==1))continue
        const found=[...node.querySelectorAll<HTMLElement>(memoryRow?'button[data-chat-memory-offer]':'details > summary, button[data-chat-code-fold], button[data-chat-copy], [data-part="gloss"], a[href], button[data-review-id], button[data-chat-inline-offer]')].filter(drawn)
        if(found.length>64||(total+=found.length)>256)return null
        for(const control of found){
          const memory=memoryRow?memoryLineOffers.get(control):undefined
          if(memoryRow&&(!memory||memory.message!==id||!currentMemoryLine(memory)||!memory.current()||control.matches(':disabled,[aria-disabled="true"]'))){transcriptRefs.delete(control);continue}
          const offer=control.hasAttribute('data-chat-pet-offer')?petOffers.get(control):undefined
          if(control.hasAttribute('data-chat-pet-offer')&&(!offer||!offer.current()||control.matches(':disabled,[aria-disabled="true"]'))) {transcriptRefs.delete(control);continue}
          const kind=memory?.kind??offer?.kind??(control.matches('details > summary, [data-chat-code-fold]')?'fold':control.hasAttribute('data-chat-copy')?'copy':control.matches('[data-part="gloss"]')?'gloss':control.hasAttribute('data-chat-inline-offer')?'inline':'link')
          let kept=transcriptRefs.get(control)
          if(!kept||kept.row!==node||kept.rowId!==id||kept.offer!==offer||kept.memory!==memory||kept.target!==target||kept.seat!==seat||kept.kind!==kind){kept={ref:crypto.randomUUID(),row:node,rowId:id,target,seat,kind,offer,memory};transcriptRefs.set(control,kept)}
          const expanded=kind==='fold'?control.hasAttribute('data-chat-code-fold')?control.getAttribute('aria-expanded')==='true':control.parentElement?.hasAttribute('open')===true:null
          nodes.set(kept.ref,control);controls.push({ref:kept.ref,kind,expanded})
        }
        if(!memoryRow||controls.length&&new Set(controls.map(control=>control.kind)).size===controls.length)result.push({row:{id,controls},nodes})
      }
      return result
    }
    const words=()=>main ? useChat.getState().draft.text : agentDraftOf(agent)
    const tray=()=>main ? useChat.getState().draft.attachments : useAgentImages.getState().trays[agent]??[]
    const quotes=()=>quotesOf(useQuotes.getState(),agent)
    const context=()=>main ? useReportReply.getState().report : null
    const metadata=(found:NonNullable<ReturnType<typeof locate>>):ChatDraftMetadata => ({
      hasText:words().length>0,writable:found.writable,editor:found.editor,slashVisible:found.slash!==null,
      images:tray().map(({id,handle})=>({id,pending:handle===undefined})),quotes:quotes().map(({id})=>id),
      kept:main ? useChat.getState().draft.kept.map(({id})=>id):[],
      context:context() ? {kind:context()!.kind??'report',id:context()!.id}:null,
      // Never return error detail, path, image name or any private text.
      problemPresent:main ? Boolean(useChat.getState().problem) : Boolean(useAgentImages.getState().problems[agent]),
    })
    const setText=(text:string)=>main?useChat.getState().change({type:'typed',text}):changeAgentDraft(agent,text)
    const mainLens:ChatSlashLens={
      commands:()=>{const chat=useChat.getState();return chat.commandSeat?.home===source.home&&chat.commandSeat.epoch===source.epoch?chat.commands:null},
      completes:name=>{const chat=useChat.getState(), list=slashList(chat.draft.text,chat.commands,chat.slash), at=list?.rows.findIndex(row=>row.name===name)??-1;if(at<0)return false;chat.reachCommand(at);return chat.slashKey('Tab')},
      cancel:()=>useChat.getState().slashKey('Escape'),
      reach:name=>{const chat=useChat.getState(), list=slashList(chat.draft.text,chat.commands,chat.slash), at=list?.rows.findIndex(row=>row.name===name)??-1;if(at<0)return false;chat.reachCommand(at);return true},
    }
    const row=(found:NonNullable<ReturnType<typeof locate>>,name:string)=>[...(found.slash?.querySelectorAll<HTMLElement>('[data-chat-slash-name]')??[])].filter(node=>node.getAttribute('data-chat-slash-name')===name&&drawn(node))
    let chosen='id' in action?action.id:'name' in action?action.name:null
    let transcriptResult:TranscriptRow[]|null=null
    let commands: ChatWindowReceipt['commands']=null, handoff:ChatWindowReceipt['handoff']=null
    let beforeQuotes:string[]|null=null
    let exactMemoryOffer:{node:HTMLElement;binding:MemoryLineOffer}|null=null
    let exactPetOffer:{node:HTMLElement;binding:PetOffer}|null=null
    let acted=false, initialNode:HTMLElement|null=null, petNode:HTMLElement|null=null, expectedText:string|null=null, waitingEditor:boolean|null=null, expectedLeaving=false
    const nativeTurnHandoff = (found:NonNullable<ReturnType<typeof locate>>) => {
      if (!('generation' in action) || found.editor || found.slash || !found.writable) return null
      const snapshot=hostStore.getState(), run=main ? action.run : target.startsWith('durable:') ? snapshot.snapshot.hobkins?.find(row=>row.id===target.slice(8)&&row.state==='working')?.run : agent
      if (run!==action.run) return null
      const controls=executionTargets(snapshot).filter(row=>row.kind===(main?'main':'run')&&row.agentId===undefined&&row.runId===run&&row.generation===action.generation)
      if (controls.length!==1 || !controls[0]!.canStop) return null
      const form=found.node.closest('form')
      if (!form) return null
      if (action.op==='take-back') {
        const durable=target.startsWith('durable:') ? snapshot.snapshot.hobkins?.find(row=>row.id===target.slice(8)) : undefined
        const active=snapshot.snapshot.runs?.find(row=>row.id===run)
        // Claude's native queue contract returns an empty queue; external worker turns have no local inbox.
        if (durable?.machine || durable?.engine.kind==='claude' || active?.onClaudeCode || active?.harness==='claude') return null
        const queues=exact('[data-chat-queue-target]','data-chat-queue-target',target)
        return queues.length===1&&[...queues[0]!.querySelectorAll('[data-chat-queued-entry]')].some(drawn) ? 'take-back-in-composer' : null
      }
      if (action.op==='interrupt-send' && target.startsWith('durable:') && snapshot.snapshot.hobkins?.some(row=>row.id===target.slice(8)&&row.machine)) return null
      const marker=action.op==='interrupt-send'?'[data-chat-interrupt-control="true"]':'[data-chat-stop-control="true"]'
      const buttons=[...form.querySelectorAll<HTMLElement>(marker)].filter(node=>reachable(node)&&!node.matches(':disabled,[aria-disabled="true"]'))
      return buttons.length===1 ? action.op==='interrupt-send'?'interrupt-in-composer':'stop-in-composer' : null
    }
    const beforeFound=locate(before)
    if(!beforeFound)return undefined
    if (action.op==='experiment-handoff') {
      if (beforeFound.editor || beforeFound.slash || !beforeFound.writable) return undefined
      const offered = () => exact('[data-experiment-form]', 'data-experiment-form', target.slice(8))
      let form:HTMLElement|null=null
      let pending = false, done = false, result:ExperimentReceipt|null=null
      const still = () => sameSource() && offered().length===1 && offered()[0]===form && form?.getAttribute('data-experiment-run')===action.fromRun
      return (next:UiDriveObservation):ChatWindowReceipt|'pending'|'unavailable' => {
        const found=locate(next)
        if(!found || found.node!==beforeFound.node || found.editor || found.slash || !found.writable)return 'unavailable'
        if(!pending){
          const forms=offered()
          if(!forms.length)return 'pending'
          if(forms.length!==1||forms[0]!.getAttribute('data-experiment-run')!==action.fromRun)return 'unavailable'
          form=forms[0]!
          const lens=experimentForms.get(form)
          if(!lens)return 'pending'
          pending=true
          void lens.stage(action,()=>still() && mayAct(),ownerCurrent).then(value=>{result=value;done=true},()=>{done=true})
          return 'pending'
        }
        if(!form||!still())return 'unavailable'
        if(!done)return 'pending'
        if(!result)return 'unavailable'
        const selected=form.querySelector<HTMLSelectElement>('select'), goal=form.querySelector<HTMLTextAreaElement>('textarea')
        const buttons=[...form.querySelectorAll<HTMLElement>('button[data-experiment-start="true"]')].filter(node=>drawn(node)&&reachable(node)&&!node.matches(':disabled,[aria-disabled="true"]'))
        if(form.getAttribute('data-experiment-checkout')!==result.cwd||form.getAttribute('data-experiment-revision')!==result.revision||selected?.value!==action.project||goal?.value!==action.task||buttons.length!==1)return 'pending'
        if(!mayAct()||!still())return 'unavailable'
        buttons[0]!.focus()
        if(page.activeElement!==buttons[0])return 'unavailable'
        return { op: action.op, target, state: metadata(found), commands:null, handoff:'start-in-window', chosen:null, transcript:null, noEffect:true, experiment:result }
      }
    }
    const readonly=('generation' in action)||action.op==='draft-show'||action.op==='draft-list'||action.op==='commands'||action.op==='selection'||action.op==='transcript-show'||action.op==='transcript-handoff'||action.op==='pet-handoff'
    const pet=()=>visible('button[data-hob-home][data-chat-pet]').filter(node=>reachable(node)&&!node.matches(':disabled,[aria-disabled="true"]'))
    const menu=()=>visible('[data-chat-selection-id]').filter(node=>node.getAttribute('data-chat-selection-target')===agent)
    const nativeScope=(found:NonNullable<ReturnType<typeof locate>>)=>found.editor?found.node:found.node.closest('form')
    const targetChip=(found:NonNullable<ReturnType<typeof locate>>,attr:string,id:string)=>[...(nativeScope(found)?.querySelectorAll<HTMLElement>(`[${attr}]`)??[])].some(node=>node.getAttribute(attr)===id&&drawn(node))
    return (next:UiDriveObservation):ChatWindowReceipt|'pending'|'unavailable' => {
      if (!sameSource()) return 'unavailable'
      const found=locate(next)
      // A native prompt transition can temporarily cover its old input. A different overlay never authorizes an effect.
      if (!found) return acted&&waitingEditor!==null&&next.visible&&next.owner===before.owner&&next.routeKey===before.routeKey&&['dialog',null].includes(next.overlay) ? 'pending':'unavailable'
      if (acted) {
        if (waitingEditor!==null&&found.editor!==waitingEditor) return 'pending'
        if (expectedLeaving&&found.node.getAttribute('data-chat-prompt-leaving')!=='true') return 'pending'
        if (waitingEditor===null&&found.node!==initialNode) return 'unavailable'
        if(expectedText!==null&&words()!==expectedText) return 'unavailable'
        if(action.op.startsWith('transcript-')){
          const current=transcript();if(!current)return 'unavailable'
          if(action.op==='transcript-fold'&&!current.some(item=>item.row.controls.some(c=>c.ref===action.id&&c.expanded===action.expanded)))return 'pending'
          if(action.op==='transcript-handoff'&&!current.some(item=>item.nodes.has(action.id)))return 'unavailable'
          if(exactMemoryOffer && (!current.some(item=>item.nodes.get(action.op==='transcript-handoff'?action.id:'')===exactMemoryOffer!.node) || page.activeElement!==exactMemoryOffer.node || memoryLineOffers.get(exactMemoryOffer.node)!==exactMemoryOffer.binding || !currentMemoryLine(exactMemoryOffer.binding) || !exactMemoryOffer.binding.current() || !reachable(exactMemoryOffer.node)))return 'unavailable'
          if(exactPetOffer && (!current.some(item=>item.nodes.get(action.op==='transcript-handoff'?action.id:'')===exactPetOffer!.node) || page.activeElement!==exactPetOffer.node || petOffers.get(exactPetOffer.node)!==exactPetOffer.binding || !exactPetOffer.binding.current() || !reachable(exactPetOffer.node)))return 'unavailable'
          const cursor=action.op==='transcript-show'?action.since:undefined
          if(cursor!==undefined){
            const indices=current.flatMap((item,i)=>item.row.id===cursor?[i]:[])
            if(indices.length!==1)return 'unavailable'
            transcriptResult=current.slice(indices[0]!+1).map(item=>item.row)
          }else transcriptResult=current.map(item=>item.row)
        }
        if('generation' in action&&nativeTurnHandoff(found)!==handoff)return 'unavailable'
        if(action.op==='pet-handoff'){const visible=pet();if(visible.length!==1||visible[0]!==petNode)return 'unavailable'}
        if(action.op==='command-handoff'&&row(found,action.name).filter(node=>node.getAttribute('aria-selected')==='true').length!==1) return 'pending'
        if(action.op==='quote-selection'&&beforeQuotes&&!quotes().some(quote=>!beforeQuotes!.includes(quote.id)))return 'pending'
        if(action.op==='command-cancel'&&found.slash) return 'pending'
        return {op:action.op,target,state:metadata(found),commands,handoff,chosen,transcript:transcriptResult,...('generation' in action?{noEffect:true as const}:{})}
      }
      if(found.node!==beforeFound.node || found.editor!==beforeFound.editor || (!readonly&&!found.writable)) return 'unavailable'
      initialNode=found.node
      const lens=found.editor?null:main?mainLens:agentSlashLenses.get(found.node)
      if (!mayAct()) return 'unavailable'
      switch(action.op) {
        case 'draft-show': case 'draft-list': break
        case 'take-back': case 'interrupt-send': case 'stop-handoff': {const native=nativeTurnHandoff(found);if(!native)return 'unavailable';handoff=native;break}
        case 'pet-handoff': {const visible=pet();if(!main||found.editor||found.slash||visible.length!==1)return 'unavailable';petNode=visible[0]!;handoff='pet-in-window';break}
        case 'transcript-show': {if(found.editor||found.slash||!transcript())return 'unavailable';break}
        case 'transcript-fold': case 'transcript-handoff': {
          if(found.editor||found.slash)return 'unavailable'
          const items=transcript();const matches=items?.filter(item=>item.nodes.has(action.id))??[]
          if(matches.length!==1)return 'unavailable'
          const control=matches[0]!.row.controls.find(c=>c.ref===action.id)!, node=matches[0]!.nodes.get(action.id)!
          if(action.op==='transcript-handoff'){if(control.kind==='fold'||!reachable(node)||node.matches(':disabled,[aria-disabled="true"]'))return 'unavailable';if(control.kind==='memory-see'||control.kind==='memory-undo'){const binding=memoryLineOffers.get(node);if(!binding||binding.kind!==control.kind||!currentMemoryLine(binding)||!binding.current())return 'unavailable';exactMemoryOffer={node,binding};node.focus();if(page.activeElement!==node||memoryLineOffers.get(node)!==binding||!currentMemoryLine(binding)||!binding.current()||!sameSource())return 'unavailable'}if(control.kind==='pet-use'||control.kind==='pet-replace'){const binding=petOffers.get(node);if(!binding||binding.kind!==control.kind||!binding.current())return 'unavailable';exactPetOffer={node,binding};node.focus();if(page.activeElement!==node||petOffers.get(node)!==binding||!binding.current()||!sameSource())return 'unavailable'}handoff=`${control.kind}-in-window`;break}
          if(!('expanded' in action)||control.kind!=='fold'||!reachable(node))return 'unavailable'
          if(control.expanded!==action.expanded)node.click()
          break
        }
        case 'draft-set': case 'draft-append': {
          const text=action.op==='draft-set'?action.text:words()+action.text
          if(text.length>(target.startsWith('durable:')?HOBKIN_MESSAGE_MAX:MAX))return 'unavailable'
          setText(text);expectedText=text;break
        }
        case 'open-prompt':
          if(found.slash)return 'unavailable'
          if(!found.editor){main?useChat.getState().change({type:'editor-toggled'}):useAgentPrompt.setState({agent});waitingEditor=true}
          break
        case 'draft-keep':
          if(!main||!found.editor||context()||quotes().length||(!words().trim()&&!tray().length))return 'unavailable'
          useChat.getState().change({type:'leave-kept',id:crypto.randomUUID(),at:Date.now()}); waitingEditor=false;expectedText='';break
        case 'draft-restore': case 'draft-delete': {
          if(!main||!found.editor||context()||quotes().length)return 'unavailable'
          if(action.id!=='current'){
            if(!useChat.getState().draft.kept.some(entry=>entry.id===action.id))return 'unavailable'
            useChat.getState().change({type:'draft-opened',id:action.id,at:Date.now(),keepAs:crypto.randomUUID()})
          } else if(action.op==='draft-restore')return 'unavailable'
          if(action.op==='draft-delete') {
            if(!words().trim()&&!tray().length)return 'unavailable'
            useChat.getState().change({type:'editor-escaped',at:Date.now(),id:crypto.randomUUID()});expectedLeaving=true;handoff='choose-delete'
          }
          break
        }
        case 'commands': {
          const listed=lens?.commands();if(!listed||listed.length>512)return 'unavailable'
          commands=listed.filter(item=>chatCommand(item.name)).map(({name,source,count})=>({name,source,count}));break
        }
        case 'complete':
          if(!lens?.commands()?.some(item=>item.name===action.name)||row(found,action.name).length!==1||!lens.completes(action.name))return 'unavailable'
          expectedText=`${action.name} `;break
        case 'command-cancel': if(!found.slash||!lens?.cancel())return 'unavailable';break
        case 'command-handoff':
          if(!lens?.commands()?.some(item=>item.name===action.name)||row(found,action.name).length!==1||!lens.reach?.(action.name))return 'unavailable'
          handoff='execute-in-composer';break
        case 'detach-image':
          if(!tray().some(item=>item.id===action.id)||!targetChip(found,'data-chat-image-id',action.id))return 'unavailable'
          main?useChat.getState().detach(action.id):useAgentImages.getState().detach(agent,action.id);break
        case 'detach-quote':
          if(!quotes().some(item=>item.id===action.id)||!targetChip(found,'data-chat-quote-id',action.id))return 'unavailable'
          dropQuote(agent,action.id);break
        case 'attach-context': {
          if(!main||found.editor||context()&& (context()!.id!==action.id||(context()!.kind??'report')!==action.contextKind))return 'unavailable'
          const buttons=visible('[data-chat-context-kind]').filter(node=>node.getAttribute('data-chat-context-kind')===action.contextKind&&node.getAttribute('data-chat-context-id')===action.id&&reachable(node)&&!node.matches(':disabled,[aria-disabled="true"]'))
          if(buttons.length!==1)return 'unavailable'
          buttons[0].click();break
        }
        case 'detach-context':
          if(!main||found.editor||context()?.id!==action.id||(context()?.kind??'report')!==action.contextKind||!targetChip(found,'data-chat-context-chip',action.id))return 'unavailable'
          useReportReply.getState().clear();break
        case 'selection': {
          const selected=menu();if(selected.length!==1)return 'unavailable';chosen=selected[0]!.getAttribute('data-chat-selection-id');if(!chosen)return 'unavailable';break
        }
        case 'quote-selection': {
          if(found.editor)return 'unavailable'
          const selected=menu().filter(node=>node.getAttribute('data-chat-selection-id')===action.id)
          const button=selected.length===1?selected[0]!.querySelector<HTMLElement>('[data-chat-selection-comment]'):null
          if(!button||!drawn(button)||!reachable(button)||button.matches(':disabled,[aria-disabled="true"]'))return 'unavailable'
          const binding=selectionComments.get(selected[0]!)
          if(!binding||binding.id!==action.id||binding.target!==agent)return 'unavailable'
          beforeQuotes=quotes().map(quote=>quote.id);if(!binding.add())return 'unavailable';break
        }
        case 'attach-image': {
          const buttons=[...(nativeScope(found)?.querySelectorAll<HTMLElement>('[data-chat-attach-image]')??[])].filter(node=>drawn(node)&&reachable(node)&&!node.matches(':disabled,[aria-disabled="true"]'))
          if(buttons.length!==1)return 'unavailable';handoff='choose-image';break
        }
        default:return 'unavailable'
      }
      acted=true
      return 'pending'
    }
  }
}
