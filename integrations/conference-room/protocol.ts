import { Type, type Static, type TProperties } from 'typebox'
import { Check, Errors } from 'typebox/value'

export const object = <P extends TProperties>(fields: P) => Type.Object(fields, { additionalProperties: false })
export const line = (maxLength = 1200) => Type.String({ minLength: 1, maxLength, pattern: '\\S' })
const list = (maxItems: number) => Type.Array(line(400), { maxItems, uniqueItems: true })
const reading = { files: list(4), focus: line(240), search: Type.Optional(line(100)) }
const finding = {
  label: Type.Union([Type.Literal('promising'), Type.Literal('disputed'), Type.Literal('dead-end')]),
  text: line(400), source: line(400),
}
const response = Type.Union([
  object({ type: Type.Literal('ack'), ...reading }),
  object({ type: Type.Literal('decline'), text: line() }),
  object({ type: Type.Literal('opening'), notes: line(), text: line(), source: line(400) }),
  object({ type: Type.Literal('look'), ...reading }),
  object({ type: Type.Literal('say'), text: line(), replyTo: Type.Optional(line(128)), finding: Type.Optional(object(finding)) }),
  object({ type: Type.Literal('propose'), text: line(), rationale: line(), evidence: list(6), parents: Type.Optional(list(6)) }),
  object({ type: Type.Literal('withdraw'), text: line() }),
  object({ type: Type.Literal('vote'), yes: Type.Boolean(), reason: line() }),
  object({ type: Type.Literal('done'), text: line(), next: Type.Optional(Type.Union([
    Type.Null(), object({ decision: Type.Integer({ minimum: 1 }), step: line(400) }),
  ])) }),
  object({ type: Type.Literal('more'), text: line() }),
  object({ type: Type.Literal('note'), ...finding }),
])
export type Response = Static<typeof response>
export type Verb = Response['type']
const shapes = new Map(response.anyOf.map(shape => [shape.properties.type.const, shape] as const))

/** Use only schema-defined names and limits. Never echo a draft, an unknown key or the value of a ballot. */
function invalidShape(value: unknown, allowed: readonly Verb[]) {
  const verb = allowed.find(verb => value !== null && typeof value === 'object' && 'type' in value && value.type === verb)
  const shape = verb && shapes.get(verb)
  if (!shape) return 'Return one JSON object with type equal to one of: ' + allowed.join(', ') + '.'
  const issue = Errors(shape, value)[0]
  if (!issue) return 'Check the response format.'
  if (issue.schemaPath.endsWith('/additionalProperties')) return 'Unexpected extra field. Use only the keys in the example.'
  const field = issue.schemaPath.match(/\/properties\/([^/]+)/g)?.map(s => s.slice(12)).join('.') ?? 'Object'
  switch (issue.keyword) {
    case 'maxLength': case 'minLength': case 'maxItems': case 'uniqueItems': case 'required': case 'type':
      return field + ' ' + issue.message + '.'
    default: return 'Check the format of ' + field + '.'
  }
}

export function decode<T extends Verb>(text: string, allowed: readonly T[]): Extract<Response, { type: T }> {
  if (text.length > 12000) throw Error('Response is too long.')
  const output = text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')
  let data: unknown
  try { data = JSON.parse(output) } catch { throw Error('Expected a single JSON response.') }
  if (!Check(response, data) || !allowed.some(type => type === data.type)) throw Error(invalidShape(data, allowed))
  return data as Extract<Response, { type: T }>
}
