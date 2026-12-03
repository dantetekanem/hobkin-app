import type { Blockquote, Root, RootContent } from 'mdast'
import type { Plugin } from 'unified'
import { foldBody, foldRanges } from '../reports/folds.ts'

/** Turn only matched HTML disclosure blocks into native controls. All other raw HTML stays text. */
export const remarkFolds: Plugin<[], Root> = function () {
  const fold = (tree: Root, source: string) => {
    const ranges = foldRanges(source)
    if (!ranges.length) return
    const nodes = tree.children
    const result: RootContent[] = []
    const parse = (text: string) => {
      const inner = this.parse(text) as Root
      fold(inner, text)
      // A full Markdown document parses into blocks and definitions, never bare inline nodes.
      return inner.children as Blockquote['children']
    }
    for (let index = 0; index < nodes.length; index++) {
      const node = nodes[index]!
      const range = node.type === 'html' && ranges.find(({ from }) => from.start === node.position?.start.offset)
      if (!range) {
        result.push(node)
        continue
      }
      let last = index
      while (last + 1 < nodes.length && (nodes[last]!.position?.end.offset ?? 0) < range.to.end) last++
      const end = nodes[last]!
      if (end.type !== 'html') {
        result.push(node)
        continue
      }
      const { summary, start } = foldBody(source, range)
      result.push({
        type: 'blockquote',
        data: { hName: 'details', hProperties: { open: range.from.open } },
        children: [
          { type: 'paragraph', data: { hName: 'summary' }, children: [{ type: 'text', value: summary }] },
          ...parse(source.slice(start, range.to.start)),
        ],
      })
      // CommonMark can include the prose after </details> in the same raw HTML block.
      result.push(...parse(source.slice(range.to.end, end.position?.end.offset)))
      index = last
    }
    tree.children = result
  }
  return (tree, file) => fold(tree, String(file))
}
