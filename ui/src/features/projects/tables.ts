type FieldKind = 'text' | 'number' | 'date' | 'check'

export type Table = {
  id: string
  name: string
  fields: { id: string; name: string; kind: FieldKind }[]
  rows: { id: string; item: string; cells: Record<string, string> }[]
}

type Row = Table['rows'][number]
type Field = Table['fields'][number]

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function hasDistinctIds(values: { id: string }[]) {
  return new Set(values.map(({ id }) => id)).size === values.length
}

function isField(value: unknown): value is Field {
  return isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string'
    && (value.kind === 'text' || value.kind === 'number' || value.kind === 'date' || value.kind === 'check')
}

function isRow(value: unknown): value is Row {
  return isRecord(value) && typeof value.id === 'string' && typeof value.item === 'string'
    && isRecord(value.cells) && Object.values(value.cells).every((cell) => typeof cell === 'string')
}

export function isTable(value: unknown): value is Table {
  return isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string'
    && Array.isArray(value.fields) && value.fields.every(isField) && hasDistinctIds(value.fields)
    && Array.isArray(value.rows) && value.rows.every(isRow) && hasDistinctIds(value.rows)
}

export function cellValue(row: Row, fieldId: string): string {
  return Object.hasOwn(row.cells, fieldId) ? row.cells[fieldId] ?? '' : ''
}

export function isChecked(value: string): boolean {
  return value === 'true' || value === '1'
}

export function filterRows(table: Table, items: { id: string; title: string }[], query: string): Row[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return table.rows
  const titles = new Map(items.map(({ id, title }) => [id, title]))
  return table.rows.filter((row) => {
    const values = table.fields.map(({ id, kind }) => {
      const value = cellValue(row, id)
      return kind === 'check' ? (isChecked(value) ? 'yes' : 'no') : value.toLowerCase()
    })
    values.push(titles.get(row.item)?.toLowerCase() ?? '')
    return words.every((word) => values.some((value) => value.includes(word)))
  })
}
