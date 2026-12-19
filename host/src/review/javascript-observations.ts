/** The host already ships Babel. Parse, never evaluate; never paste expressions, messages or object values. */
import { parse } from '@babel/parser'
import { traverseFast, type Node, type Statement } from '@babel/types'

export type Threshold = { name: string; op: '<' | '>' | '<=' | '>='; limit: number }

interface Reading {
  threshold?: Threshold
  line: number
  start: number
  end: number
  text: string
  contrast?: string
}

function name(node: Node | null | undefined, depth = 0): string | null {
  if (!node || depth > 4) return null
  if (node.type === 'ThisExpression') return 'this'
  if (node.type === 'Identifier' && /^[\w$]{1,42}$/.test(node.name)) return node.name
  if (node.type === 'MemberExpression' && !node.computed) {
    const left = name(node.object, depth + 1), right = name(node.property, depth + 1)
    if (left && right) return `${left}.${right}`
  }
  return null
}

function condition(node: Node, depth = 0): string | null {
  if (depth > 3) return null
  const id = name(node)
  if (id) return `\`${id}\` is truthy`
  if (node.type === 'CallExpression' && !node.arguments.length && name(node.callee)) return `\`${name(node.callee)}\` returns a truthy value`
  if (node.type === 'UnaryExpression' && node.operator === '!' && name(node.argument)) return `\`${name(node.argument)}\` is falsey`
  if (node.type === 'LogicalExpression' && node.operator !== '??') {
    const left = condition(node.left, depth + 1), right = condition(node.right, depth + 1)
    if (left && right) {
      const words = `${left} ${node.operator === '&&' ? 'and' : 'or'} ${right}`
      return depth ? `(${words})` : words
    }
  }
  if (node.type === 'BinaryExpression' && name(node.left)) {
    const right = node.right
    const literal = right.type === 'BooleanLiteral' || right.type === 'NumericLiteral' ? String(right.value)
      : right.type === 'StringLiteral' && /^[a-z_]{1,16}$/.test(right.value) ? JSON.stringify(right.value) : null
    const comparison = ({ '!==': 'is not exactly', '===': 'is exactly', '>': 'exceeds', '<': 'is below' } as Record<string, string>)[node.operator]
    if (literal && comparison) return `\`${name(node.left)}\` ${comparison} \`${literal}\``
  }
  return null
}

/** Look only within this block. No crossing a function boundary in search of a call. */
function awaited(statement: Statement): string | null {
  if (statement.type === 'BlockStatement') return statement.body.map(awaited).find(Boolean) ?? null
  if (statement.type === 'TryStatement' && !statement.finalizer) return awaited(statement.block)
  if (statement.type === 'IfStatement') return awaited(statement.consequent) ?? (statement.alternate ? awaited(statement.alternate) : null)
  if (statement.type !== 'ExpressionStatement') return null
  const expr = statement.expression
  return expr.type === 'AwaitExpression' && expr.argument.type === 'CallExpression' ? name(expr.argument.callee) : null
}

/** A fresh identity stored just before a callback, compared before the same entry is
 * removed. Never copy the marker or the contents of the options object into prose. */
function guardedCallback(declaration: Statement, save?: Statement, register?: Statement): Reading | null {
  if (declaration.type !== 'VariableDeclaration' || declaration.kind !== 'const' || declaration.declarations.length !== 1) return null
  const marker = declaration.declarations[0]!
  if (marker.id.type !== 'Identifier' || marker.init?.type !== 'ObjectExpression' || marker.init.properties.length) return null
  if (save?.type !== 'ExpressionStatement' || register?.type !== 'ExpressionStatement') return null
  const put = save.expression, invoke = register.expression
  if (put.type !== 'CallExpression' || put.arguments.length !== 2 || invoke.type !== 'CallExpression') return null
  const [key, value] = put.arguments
  if (key?.type !== 'Identifier' || !name(key) || value?.type !== 'Identifier' || value.name !== marker.id.name) return null
  const object = (expr: Node, method: string) => {
    if (expr.type !== 'MemberExpression' || expr.computed || name(expr.property) !== method) return null
    const target = expr.object
    if (target.type === 'Identifier') return target.name
    if (target.type !== 'MemberExpression' || target.computed || target.object.type !== 'ThisExpression') return null
    return target.property.type === 'PrivateName' ? '#' + target.property.id.name : name(target)
  }
  const table = object(put.callee, 'set')
  const options = invoke.arguments.at(-1)
  if (!table || options?.type !== 'ObjectExpression') return null
  const callback = options.properties.at(-1)
  if (callback?.type !== 'ObjectProperty' || callback.computed || callback.value.type !== 'ArrowFunctionExpression' ||
      callback.value.params.length || callback.value.body.type !== 'BlockStatement') return null
  const [guard, drop] = callback.value.body.body
  if (guard?.type !== 'IfStatement' || guard.alternate || guard.consequent.type !== 'ReturnStatement' || guard.consequent.argument ||
      guard.test.type !== 'BinaryExpression' || guard.test.operator !== '!==' || name(guard.test.right) !== marker.id.name) return null
  const sameKey = (expr: Node, method: string) => expr.type === 'CallExpression' && object(expr.callee, method) === table &&
    expr.arguments.length === 1 && name(expr.arguments[0]) === key.name
  if (!sameKey(guard.test.left, 'get') || drop?.type !== 'ExpressionStatement' || !sameKey(drop.expression, 'delete')) return null
  return {
    start: declaration.loc!.start.line, line: guard.loc!.start.line, end: drop.loc!.end.line,
    text: `The callback checks whether \`${key.name}\` still has its original marker. If not, it returns without deleting the entry.`,
    contrast: 'Checking only that the entry exists would also accept a replacement. A late callback could then clear the newer entry.',
  }
}

function describe(statements: Statement[], emit: (row: Reading) => void) {
  for (const [index, current] of statements.entries()) {
    const line = current.loc!.start.line
    const guarded = guardedCallback(current, statements[index + 1], statements[index + 2])
    if (guarded) emit(guarded)
    if (current.type === 'TryStatement' && current.handler?.body.body.length === 0) {
      const first = current.block.body[0]
      if (first?.type === 'ExpressionStatement' && first.expression.type === 'CallExpression') {
        const call = name(first.expression.callee)
        if (call) emit({ line, start: line, end: current.loc!.end.line, text: `A throw from \`${call}\` reaches an empty catch.`,
          contrast: 'Continuing protects the caller from that exception, but the failure can go unnoticed. This does not catch a later promise rejection.' })
      }
    }
    if (current.type !== 'IfStatement' || current.alternate) continue
    const body = current.consequent
    const last = body.type === 'BlockStatement' ? body.body.at(-1) : body
    if (last?.type !== 'ReturnStatement') continue
    const trigger = condition(current.test)
    if (!trigger) continue
    const first = body.type === 'BlockStatement' && body.body.length === 2 ? body.body[0] : null
    const action = first?.type === 'ExpressionStatement' && first.expression.type === 'CallExpression' ? first.expression : null
    const reason = action?.arguments[1]
    const outcome = action && name(action.callee) && name(action.arguments[0]) && reason?.type === 'StringLiteral' && /^[a-z_]{1,16}$/.test(reason.value)
      ? `calls \`${name(action.callee)}\` with \`${name(action.arguments[0])}\` and \`'${reason.value}'\`, then ` : ''
    const previous = statements[index - 1]
    const after = statements.slice(index + 1, index + 9)
    let effect: string | null = null
    let end = line
    for (const step of after) {
      if (step.type !== 'ExpressionStatement') break
      const expr = step.expression
      const target = expr.type === 'AssignmentExpression' ? name(expr.left) : expr.type === 'CallExpression' ? name(expr.callee) : null
      if (!target || !target.includes('.')) break
      effect = `${expr.type === 'AssignmentExpression' ? 'writing' : 'calling'} \`${target}\``
      end = step.loc!.end.line
      if (outcome || (expr.type === 'CallExpression' && !previous)) break
    }
    if (!effect) continue
    const pending = previous && awaited(previous)
    const prefix = pending ? `On the path that awaits \`${pending}\`, ` : ''
    emit({ line, start: pending ? previous!.loc!.start.line : line, end,
      text: `${prefix}${pending ? 'if' : 'If'} ${trigger}, ${outcome}returns before ${effect}.`,
      ...(pending ? { contrast: `A check only before \`${pending}\` would miss a state change while it runs. The later guard can skip follow-up work, not undo the action already started.` } : {}) })
  }
}

export function javascriptObservations(text: string, path: string): Reading[] {
  const rows: Reading[] = []
  try {
    const tree = parse(text, { sourceType: 'unambiguous', allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true,
      plugins: ['typescript', ...(path.endsWith('x') ? ['jsx' as const] : [])] })
    traverseFast(tree, node => {
      if (rows.length > 120) return
      if (node.type === 'Program' || node.type === 'BlockStatement') describe(node.body, row => rows.push(row))
      const line = node.loc!.start.line
      const at = { line, start: line, end: node.loc!.end.line }
      const result = node.type === 'ReturnStatement' ? node.argument : node.type === 'ArrowFunctionExpression' ? node.body : null
      if (result?.type === 'BinaryExpression' && result.left.type === 'Identifier' && result.right.type === 'NumericLiteral') {
        const { operator: op, right: { value: limit } } = result
        const key = name(result.left)
        if (key && (op === '<' || op === '<=' || op === '>' || op === '>=') && Number.isSafeInteger(limit) && limit < 1e9) {
          rows.push({ ...at, line: result.loc!.start.line, text: `The condition is \`${key} ${op} ${limit}\`.`, threshold: { name: key, op, limit } })
        }
      }
      if (node.type === 'ReturnStatement' && node.argument?.type === 'LogicalExpression') {
        const test = condition(node.argument)
        if (test) rows.push({ ...at, text: `The return value is truthy when ${test}.` })
      }
      if (node.type !== 'CallExpression') return
      const call = name(node.callee)
      const [first, second] = node.arguments
      if (call === 'JSON.stringify' && first?.type === 'ObjectExpression' && first.properties.length <= 10) {
        const keys = first.properties.map(prop => prop.type === 'ObjectProperty' && !prop.computed && name(prop.key))
        if (keys.length && keys.every(Boolean)) rows.push({ ...at, text: `Serializes an object with these fields: \`${keys.join(', ')}\`.` })
      } else if (call === 'Object.defineProperty' && name(first) && second?.type === 'StringLiteral' && /^\w{1,30}$/.test(second.value)) {
        rows.push({ ...at, text: `Defines \`${name(first)}.${second.value}\` explicitly.` })
      } else if ((call === 'clearInterval' || call === 'clearTimeout') && name(first)) {
        rows.push({ ...at, text: `Cancels the ${call.slice(5).toLowerCase()} \`${name(first)}\`.` })

      }
    })
  } catch { return [] } // Unsupported syntax is a missing reading, never a refused review.
  return rows.sort((a, b) => a.line - b.line)
}
