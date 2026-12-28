import { FolderOpen } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button.tsx'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog.tsx'
import { Input } from '@/components/ui/input.tsx'
import { runCommand, useHasHost } from '@/lib/host/index.ts'
import { blankProject, folderOf, imageName, itemPath, makeItem, materialPaths, newTake, validFolder, type Item, type Project } from './model.ts'

function Editor({ title, description, onClose, children }: { title: string; description: string; onClose: () => void; children: ReactNode }) {
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="max-h-[88vh] overflow-auto p-6 sm:max-w-lg">
      <DialogTitle className="pr-8 text-[20px] font-semibold">{title}</DialogTitle>
      <DialogDescription className="break-words">{description}</DialogDescription>
      {children}
    </DialogContent>
  </Dialog>
}

const clean = (value: string) => value.trim().replace(/\/+$/, '')

export function ProjectEditor({ onClose, onCreate }: { onClose: () => void; onCreate: (p: Project) => void }) {
  const live = useHasHost()
  const [name, setName] = useState('')
  const [folder, setFolder] = useState('')
  const [scope, setScope] = useState('')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const dismissed = useRef(false)
  const root = clean(folder)
  const slice = clean(scope)
  const choose = async () => {
    setBusy(true)
    try {
      const { folder } = await runCommand('work.folder.pick')
      if (folder) { setFolder(folder); setProblem('') }
    } catch { setProblem('Could not open the folder picker. Type the path instead.') }
    finally { setBusy(false) }
  }
  const create = async () => {
    if (busy) return
    if (!validFolder(root, slice)) { setProblem('Choose a folder and use a relative subfolder without hidden or parent directories.'); return }
    const project = blankProject(crypto.randomUUID(), name.trim() || (slice || root).split('/').at(-1)!, root, slice)
    if (!live) return onCreate(project)
    setBusy(true)
    try {
      const info = await runCommand('work.project.look', { folder: root })
      if (!info.folder || !validFolder(info.folder, slice)) { setProblem('Choose a local folder you can open.'); return }
      if (slice) {
        const child = await runCommand('work.project.look', { folder: `${info.folder}/${slice}` })
        if (child.folder !== `${info.folder}/${slice}`) { setProblem('That subfolder is missing or points somewhere else.'); return }
      }
      if (!dismissed.current) onCreate({ ...project, root: info.folder, work: info.known?.state === 'chosen' ? info.known.slug : '' })
    } catch { setProblem('Could not verify the folder. Check the path and the connection to Hobkin.') }
    finally { setBusy(false) }
  }
  return <Editor title="New project" description="Use a folder or just one part of it. Files stay where they are. This won’t create a repository or start Work." onClose={() => { dismissed.current = true; onClose() }}>
    <form onSubmit={e => { e.preventDefault(); void create() }}>
      <fieldset className="flex min-w-0 flex-col gap-4" disabled={busy}>
        <label className="flex flex-col gap-1">Project name<Input autoFocus value={name} onChange={e => setName(e.target.value)} placeholder="Defaults to the folder name" /></label>
        <div className="flex items-end gap-2">
          <label className="flex min-w-0 flex-1 flex-col gap-1">Root folder<Input required value={folder} onChange={e => setFolder(e.target.value)} placeholder="~/Projects/Film" /></label>
          {live && <Button variant="secondary" type="button" onClick={choose}><FolderOpen />Choose</Button>}
        </div>
        <label className="flex flex-col gap-1">Subfolder · optional<Input value={scope} onChange={e => setScope(e.target.value)} placeholder="Story/Opening" /></label>
        {problem && <p className="text-destructive" role="alert">{problem}</p>}
        <Button type="submit" className="self-end" disabled={!root || busy}>{busy ? 'Checking…' : 'Create local project'}</Button>
      </fieldset>
    </form>
  </Editor>
}

export function MaterialEditor({ project, resolved, item, storyboard, onClose, onSave }: {
  project: Project; resolved?: string; item?: Item; storyboard: boolean; onClose: () => void; onSave: (p: Project, id: string) => void
}) {
  const [kind, setKind] = useState<Item['kind'] | 'Batch'>(item?.kind ?? (storyboard ? 'Art' : 'Note'))
  const [batch, setBatch] = useState('')
  const folder = folderOf(project)
  const [title, setTitle] = useState(item?.title ?? '')
  const [body, setBody] = useState(item?.body ?? '')
  const [source, setSource] = useState(item?.path ?? '')
  const [place, setPlace] = useState(storyboard)
  const prefix = `${folder}/`
  const absolute = resolved && source.trim().startsWith(`${resolved}/`) ? `${resolved}/` : prefix
  const path = kind === 'Note' ? '' : source.trim().startsWith(absolute) ? source.trim().slice(absolute.length) : source.trim()
  const invalid = kind !== 'Note' && (!itemPath(project, path) || (kind === 'Art' && !imageName(path)))
  const { paths, skipped } = materialPaths(project, batch, resolved)
  const draft = { title: title.trim(), body: body.trim(), path }
  const unchanged = item && item.title === draft.title && item.body === draft.body && item.path === draft.path
  const disabled = kind === 'Batch' ? !paths.length || paths.length > 60 : invalid || !draft.title || (kind === 'Note' && !draft.body) || unchanged
  return <Editor title={item ? 'Edit as a new take' : 'Add material'} description={item ? 'The current take and its feedback will stay in History. The new take starts with a clean review.' : 'Notes stay in Projects. Link existing art and files by their path, without copying them.'} onClose={onClose}>
    <form className="flex min-w-0 flex-col gap-4" onSubmit={e => {
      e.preventDefault()
      if (disabled) return
      if (kind === 'Batch') {
        const at = Date.now()
        const added = paths.map(path => makeItem(crypto.randomUUID(), imageName(path) ? 'Art' : 'File', {
          title: path.split('/').at(-1)!.replace(/\.[^.]+$/, '').replace(/[-_]/g, ' '), path, body: '',
        }, at))
        onSave({ ...project, items: [...project.items, ...added], board: place ? [...project.board, ...added.map(i => i.id)] : project.board }, added[0]!.id)
        return
      }
      const next = item ? newTake(item, draft, Date.now()) : makeItem(crypto.randomUUID(), kind, draft, Date.now())
      onSave({ ...project, items: item ? project.items.map(i => i.id === item.id ? next : i) : [...project.items, next],
        board: !item && place ? [...project.board, next.id] : project.board }, next.id)
    }}>
      {!item && <div className="flex flex-wrap gap-2">{(['Note', 'Art', 'File', 'Batch'] as const).map(k => <Button type="button" key={k} variant={k === kind ? 'secondary' : 'ghost'} aria-pressed={k === kind} onClick={() => setKind(k)}>{k === 'Art' ? 'Concept art' : k === 'Batch' ? 'Paste paths' : k}</Button>)}</div>}
      {kind === 'Batch' ? <label className="flex flex-col gap-2">Paste image or text file paths
        <span className="text-[13px] text-muted-foreground">Select files in Finder and press ⌥⌘C. Paste up to 60 paths, one per line, from {prefix}</span>
        <textarea autoFocus rows={6} className="resize-y rounded-lg border border-input p-3 font-mono text-xs" value={batch} onChange={e => setBatch(e.target.value)} />
        <span role="status" className="text-[13px]">{paths.length} new · {skipped} duplicate or outside this folder. Files load when previewed.</span>
      </label> : <>
      <label className="flex flex-col gap-1">Title<Input autoFocus required value={title} onChange={e => setTitle(e.target.value)} /></label>
      {kind !== 'Note' && <label className="flex min-w-0 flex-col gap-1">{kind === 'Art' ? 'Image' : 'File'} path
        <span className="text-xs break-words text-muted-foreground select-text">Relative to {prefix}</span>
        <Input required value={source} onChange={e => setSource(e.target.value)} placeholder={kind === 'Art' ? 'ConceptArt/porch.jpg' : 'Story/README.md'} />
        {invalid && path && <span className="text-xs text-destructive">Use a path inside this project{kind === 'Art' ? ' ending in an image extension' : ''}.</span>}
      </label>}
      <label className="flex flex-col gap-1">{kind === 'Note' ? 'Note' : 'Direction · optional'}
        <textarea rows={5} className="resize-y rounded-lg border border-input p-3" required={kind === 'Note'} value={body} onChange={e => setBody(e.target.value)} />
      </label>
      </>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {!item && <label className="flex items-center gap-2"><input type="checkbox" checked={place} onChange={e => setPlace(e.target.checked)} />Add to storyboard</label>}
        <Button type="submit" className="ml-auto" disabled={disabled}>{item ? 'Save new take' : 'Add material'}</Button>
      </div>
    </form>
  </Editor>
}
