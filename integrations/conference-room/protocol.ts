import { Type, type Static, type TProperties } from 'typebox'
import { Check, Errors } from 'typebox/value'

export const object = <P extends TProperties>(fields: P) => Type.Object(fields, { additionalProperties: false })
export const line = (maxLength = 1200) => Type.String({ minLength: 1, maxLength, pattern: '\\S' })
// The delivery is part of the ballot, not a writing assignment for the reporter.
const action = { who: line(160), when: line(320), fallback: line(500) }
export const deliverySchema = Type.Union([
  object({ kind: Type.Literal('conversation'), channel: Type.Optional(line(80)), answer: line(1000), reply: line(600), ...action }),
  object({
    kind: Type.Literal('message'),
    channel: line(80),
    subject: Type.Optional(line(200)),
    answer: line(2000),
    who: line(160),
    when: Type.Optional(line(320)),
    reply: Type.Optional(line(600)),
    fallback: Type.Optional(line(500)),
  }),
  object({ kind: Type.Literal('decision'), answer: line(1000), check: line(500), ...action }),
  object({ kind: Type.Literal('advice'), answer: line(1500), avoid: line(600), check: line(500) }),
  object({ kind: Type.Literal('finding'), answer: line(1000), limit: line(500), check: line(500) }),
])
export type Delivery = Static<typeof deliverySchema>

const list = (maxItems: number) => Type.Array(line(400), { maxItems, uniqueItems: true })
const refs = Type.Array(line(400), {minItems:1, maxItems:12, uniqueItems:true})
const concern = object({question:line(320),position:line(900),evidence:refs,challenge:line(600),change:line(600)})
const reading = { files: list(4), records:Type.Optional(list(10)), focus: line(240), search: Type.Optional(line(100)) }
const finding = {
  label: Type.Union([Type.Literal('promising'), Type.Literal('disputed'), Type.Literal('dead-end')]),
  text: line(400), source: line(400),
}
const response = Type.Union([
  object({ type: Type.Literal('ack'), ...reading }),
  object({ type: Type.Literal('decline'), text: line() }),
  object({ type: Type.Literal('screen'), picks:list(64), hold:list(64), pass:list(64), summary:line(4000) }),
  object({ type: Type.Literal('opening'), notes:line(3000), text:line(2200), source:line(400), findings:line(6000),
    concerns:Type.Array(concern,{minItems:1,maxItems:48,uniqueItems:true}) }),
  object({ type: Type.Literal('organize'), groups:Type.Array(object({title:line(320),owner:line(128),concerns:list(500)}),{minItems:1,maxItems:500}) }),
  object({ type: Type.Literal('agenda'), split:list(500), add:Type.Array(concern,{maxItems:24}) }),
  object({ type: Type.Literal('raise'), concern }),
  object({ type: Type.Literal('observation'), status:Type.Union([Type.Literal('resolved'),Type.Literal('blocked')]),text:line(1600),evidence:refs }),
  object({ type: Type.Literal('draft'), summary:line(850), body:line(24000) }),
  object({ type: Type.Literal('review'), approved:Type.Boolean(), text:line(2400) }),
  object({ type: Type.Literal('look'), ...reading }),
  object({ type: Type.Literal('say'), text:line(1800), objection:Type.Optional(Type.Boolean()), replyTo: Type.Optional(line(128)), finding: Type.Optional(object(finding)) }),
  object({ type: Type.Literal('propose'), text: line(1800), rationale: line(1800), evidence: refs, parents: Type.Optional(list(6)) }),
  object({ type: Type.Literal('withdraw'), text: line() }),
  object({ type: Type.Literal('vote'), yes: Type.Boolean(), reason: line() }),
  object({ type: Type.Literal('done'), text: line(), next: Type.Optional(Type.Union([
    Type.Null(), object({ decision: Type.Integer({ minimum: 1 }), step: line(400) }),
  ])) }),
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
  if (text.length > 65000) throw Error('Response is too long.')
  const output = text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')
  let data: unknown
  try { data = JSON.parse(output) } catch { throw Error('Expected a single JSON response.') }
  if (!Check(response, data) || !allowed.some(type => type === data.type)) throw Error(invalidShape(data, allowed))
  return data as Extract<Response, { type: T }>
}
