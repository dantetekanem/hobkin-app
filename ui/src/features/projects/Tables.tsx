import { ArrowUpRight, CalendarDays, Check, Columns3, Hash, Link2, Pencil, Plus, Search, SquareCheck, Table2, Type } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button.tsx'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog.tsx'
import { Input } from '@/components/ui/input.tsx'
import { cn } from '@/lib/utils.ts'
import { cellValue, filterRows, isChecked, type Table } from './tables.ts'

type Item = { id: string; title: string }
type Row = Table['rows'][number]
type Kind = Table['fields'][number]['kind']
type Props = {
  tables: Table[]
  initial?: string
  items: Item[]
  onChange: (tables: Table[]) => void
  onOpen: (id: string) => void
}

const kinds = {
  text: { label: 'Text', Icon: Type },
  number: { label: 'Number', Icon: Hash },
  date: { label: 'Date', Icon: CalendarDays },
  check: { label: 'Checkbox', Icon: SquareCheck },
} satisfies Record<Kind, { label: string; Icon: typeof Type }>

function fieldKind(value: FormDataEntryValue | null): Kind {
  return value === 'number' || value === 'date' || value === 'check' ? value : 'text'
}

const selectClass = 'block h-8 w-full min-w-0 rounded-lg border border-input bg-popover px-2.5 text-[13px] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50'
const headerCell = 'border-b border-border px-3 py-2.5 text-left font-medium'
const bodyCell = 'border-b border-border/60 px-3 py-2'

export function Tables({ tables, initial, items, onChange, onOpen }: Props) {
  const [selected, setSelected] = useState(initial ?? '')
  const active = tables.find(({ id }) => id === selected) ?? tables[0]

  return (
    <section aria-label="Project tables" className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-5 sm:px-7 sm:py-6">
      <header className="flex shrink-0 flex-wrap items-start justify-between gap-x-5 gap-y-3">
        <div>
          <h2 className="font-heading text-xl font-medium tracking-tight">Tables</h2>
          <p className="mt-1 text-[13px] text-muted-foreground">Keep structured records alongside your project items.</p>
        </div>
        <CreateDefinition type="table" onSave={(name) => {
          const id = crypto.randomUUID()
          onChange([...tables, { id, name, fields: [], rows: [] }])
          setSelected(id)
        }} />
      </header>
      {active ? (
        <>
          <div role="group" aria-label="Choose table" className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-border pb-2.5 pt-1">
            {tables.map(({ id, name }) => (
              <Button key={id} type="button" variant="ghost" aria-pressed={active.id === id} title={name}
                className={cn('max-w-[15rem]', active.id === id ? 'bg-sun/20 text-sun-fg hover:bg-sun/30 hover:text-sun-fg' : 'text-muted-foreground')}
                onClick={() => setSelected(id)}>
                <Table2 aria-hidden="true" />
                <span className="truncate">{name}</span>
              </Button>
            ))}
          </div>
          <TableEditor key={active.id} table={active} items={items} onOpen={onOpen}
            onChange={(next) => onChange(tables.map((table) => table.id === next.id ? next : table))} />
        </>
      ) : (
        <div className="grid min-h-44 place-content-center gap-2 rounded-2xl border border-dashed border-border bg-surface/50 p-5 text-center text-[13px]">
          <Table2 className="mx-auto mb-1 size-5 text-sun-fg" aria-hidden="true" />
          <p className="text-sm font-medium">No tables yet</p>
          <p className="text-muted-foreground">Create a table to choose your columns and add records.</p>
        </div>
      )}
    </section>
  )
}

function TableEditor({ table, items, onChange, onOpen }: {
  table: Table; items: Item[]; onChange: (table: Table) => void; onOpen: Props['onOpen']
}) {
  const [query, setQuery] = useState('')
  const rows = filterRows(table, items, query)
  const itemTitles = new Map(items.map(({ id, title }) => [id, title]))
  const rowNumbers = new Map(table.rows.map(({ id }, index) => [id, index + 1]))
  const count = table.rows.length
  const actions = (
    <div className="flex flex-wrap items-center gap-1.5">
      <CreateDefinition type="column" onSave={(name, kind) => onChange({ ...table, fields: [...table.fields, { id: crypto.randomUUID(), name, kind }] })} />
      <EditRecord table={table} items={items} onSave={(row) => {
        onChange({ ...table, rows: [...table.rows, row] })
        setQuery('')
      }} />
    </div>
  )

  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-3">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5">
        <label className="relative block min-w-36 max-w-72 flex-1">
          <Search className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground" aria-hidden="true" />
          <Input type="search" aria-label="Filter records" placeholder="Filter records…" className="bg-background pl-8 text-[13px]"
            value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
        </label>
        {actions}
      </div>
      <div role="region" aria-label={`${table.name} records`} tabIndex={0}
        className="min-h-28 overflow-auto rounded-xl border border-border bg-background outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <table aria-label={table.name} className="w-full border-separate border-spacing-0 text-[13px]">
          <thead className="sticky top-0 z-10 bg-surface text-muted-foreground">
            <tr>
              <th scope="col" className={cn(headerCell, 'w-14')}><Hash className="size-4" aria-hidden="true" /><span className="sr-only">Record</span></th>
              {table.fields.map(({ id, name, kind }) => {
                const { Icon, label } = kinds[kind]
                return (
                  <th key={id} scope="col" className={cn(headerCell, kind === 'check' ? 'min-w-28' : 'min-w-36')}>
                    <span className="flex items-center gap-2 whitespace-nowrap" title={`${name} · ${label}`}>
                      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                      <span className="max-w-52 truncate">{name}</span>
                    </span>
                  </th>
                )
              })}
              <th scope="col" className={cn(headerCell, 'min-w-40')}>
                <span className="flex items-center gap-2 whitespace-nowrap"><Link2 className="size-3.5" aria-hidden="true" />Linked item</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.length ? rows.map((row) => (
              <tr key={row.id} className="hover:bg-surface/50 [&:last-child>td]:border-b-0">
                <td className={cn(bodyCell, 'py-1 pl-1.5 pr-1')}>
                  <EditRecord table={table} items={items} row={row} number={rowNumbers.get(row.id)}
                    onSave={(next) => onChange({ ...table, rows: table.rows.map((record) => record.id === next.id ? next : record) })}
                    onRemove={() => onChange({ ...table, rows: table.rows.filter(({ id }) => id !== row.id) })} />
                </td>
                {table.fields.map(({ id, kind }) => {
                  const value = cellValue(row, id)
                  return (
                    <td key={id} className={cn(bodyCell, kind === 'number' && 'tabular-nums')}>
                      {kind === 'check' && isChecked(value) ? (
                        <span className="inline-flex size-5 items-center justify-center rounded bg-sun/20 align-middle text-sun-fg">
                          <Check className="size-3.5" aria-hidden="true" /><span className="sr-only">Checked</span>
                        </span>
                      ) : kind === 'check' ? (
                        <span className="inline-block size-5 rounded border border-border-strong align-middle"><span className="sr-only">Unchecked</span></span>
                      ) : value ? (
                        <span className="block max-w-72 truncate" title={value}>{value}</span>
                      ) : (
                        <span className="text-muted-foreground">–</span>
                      )}
                    </td>
                  )
                })}
                <td className={cn(bodyCell, 'py-1')}>
                  {row.item && itemTitles.has(row.item) ? (
                    <Button type="button" size="sm" variant="ghost" title={itemTitles.get(row.item)} onClick={() => onOpen(row.item)} className="max-w-56 px-1.5 text-sun-fg hover:text-sun-fg">
                      <span className="truncate">{itemTitles.get(row.item)}</span><ArrowUpRight aria-hidden="true" />
                    </Button>
                  ) : <span className="text-muted-foreground">{row.item ? 'Item unavailable' : '–'}</span>}
                </td>
              </tr>
            )) : (
              <tr>
                <td colSpan={table.fields.length + 2} className="px-4 py-9 text-muted-foreground">
                  <p className="max-w-60">{query.trim() ? 'No records match this filter.' : table.fields.length ? 'No records yet. Add a record to start filling this table.' : 'Add a column to choose what to track.'}</p>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p role="status" className="shrink-0 text-[13px] tabular-nums text-muted-foreground">
        {query.trim() ? `${rows.length} of ` : ''}{count} {count === 1 ? 'record' : 'records'} · {table.fields.length} {table.fields.length === 1 ? 'column' : 'columns'}
      </p>
    </div>
  )
}

function CreateDefinition({ type, onSave }: { type: 'table' | 'column'; onSave: (name: string, kind: Kind) => void }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const isColumn = type === 'column'

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!name.trim()) return
    onSave(name.trim(), fieldKind(new FormData(event.currentTarget).get('kind')))
    setOpen(false)
    setName('')
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { setOpen(next); if (!next) setName('') }}>
      <DialogTrigger render={<Button variant={isColumn ? 'outline' : 'default'} />}>
        {isColumn ? <Columns3 aria-hidden="true" /> : <Plus aria-hidden="true" />}
        {isColumn ? 'Add column' : 'New table'}
      </DialogTrigger>
      <DialogContent showCloseButton={false}>
        <DialogTitle>{isColumn ? 'Add a column' : 'Create a table'}</DialogTitle>
        <DialogDescription>{isColumn ? 'Choose what this column will hold.' : 'Give the table a name. You can add columns and records next.'}</DialogDescription>
        <form onSubmit={submit} className="grid gap-4">
          <label className="grid gap-1.5 text-[13px] font-medium">
            {isColumn ? 'Column name' : 'Table name'}
            <Input required value={name} onChange={(event) => setName(event.currentTarget.value)} />
          </label>
          {isColumn && (
            <label className="grid gap-1.5 text-[13px] font-medium">
              Type
              <select name="kind" className={selectClass} defaultValue="text">
                {Object.entries(kinds).map(([kind, { label }]) => <option key={kind} value={kind}>{label}</option>)}
              </select>
            </label>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
            <Button type="submit" disabled={!name.trim()}>{isColumn ? 'Add column' : 'Create table'}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function EditRecord({ table, items, row, number, onSave, onRemove }: {
  table: Table; items: Item[]; row?: Row; number?: number; onSave: (row: Row) => void; onRemove?: () => void
}) {
  const [open, setOpen] = useState(false)
  const [removing, setRemoving] = useState(false)
  const missingItem = row?.item && !items.some(({ id }) => id === row.item) ? row.item : ''

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const cells = Object.fromEntries(table.fields.map(({ id, kind }) => {
      const value = data.get(`field:${id}`)
      return [id, kind === 'check' ? String(value !== null) : String(value ?? '')]
    }))
    onSave({ id: row?.id ?? crypto.randomUUID(), item: String(data.get('item') ?? ''), cells })
    setOpen(false)
    setRemoving(false)
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { setOpen(next); if (!next) setRemoving(false) }}>
      {row ? (
        <DialogTrigger render={<Button size="sm" variant="ghost" aria-label={`Edit record ${number}`} className="gap-1 px-1.5 tabular-nums text-muted-foreground" />}>
          <Pencil aria-hidden="true" />{number}
        </DialogTrigger>
      ) : (
        <DialogTrigger render={<Button />}><Plus aria-hidden="true" />Add record</DialogTrigger>
      )}
      <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-auto sm:max-w-md">
        <DialogTitle>{row ? `Edit record ${number}` : 'Add a record'}</DialogTitle>
        <DialogDescription>{table.name}</DialogDescription>
        <form onSubmit={submit} className="grid gap-3">
          {table.fields.map(({ id, name, kind }) => {
            const value = row ? cellValue(row, id) : ''
            return kind === 'check' ? (
              <label key={id} className="flex min-h-8 items-center gap-2 text-[13px] font-medium">
                <input type="checkbox" name={`field:${id}`} defaultChecked={isChecked(value)} className="size-4 accent-sun-fg" />
                <span className="wrap-anywhere">{name}</span>
              </label>
            ) : (
              <label key={id} className="grid gap-1.5 text-[13px] font-medium">
                <span className="wrap-anywhere">{name}</span>
                <Input type={kind} name={`field:${id}`} defaultValue={value} step={kind === 'number' ? 'any' : undefined} />
              </label>
            )
          })}
          <label className="grid gap-1.5 text-[13px] font-medium">
            Linked item
            <select name="item" defaultValue={row?.item ?? ''} className={selectClass}>
              <option value="">None</option>
              {missingItem && <option value={missingItem}>Item unavailable</option>}
              {items.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
            </select>
          </label>
          <div className="mt-1 flex flex-wrap justify-end gap-2">
            {onRemove && <Button type="button" variant="ghost" className="mr-auto text-destructive" onClick={() => setRemoving(true)}>Remove</Button>}
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
            <Button type="submit">{row ? 'Save record' : 'Add record'}</Button>
          </div>
          {removing && onRemove && (
            <div role="group" aria-label="Confirm removal" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 p-2.5 text-[13px]">
              Remove this record?
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" onClick={() => setRemoving(false)}>Keep record</Button>
                <Button type="button" variant="destructive" onClick={() => { setOpen(false); onRemove() }}>Remove record</Button>
              </div>
            </div>
          )}
        </form>
      </DialogContent>
    </Dialog>
  )
}
