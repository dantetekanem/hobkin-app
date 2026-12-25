import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportReportPdf, renderReportHtml, uniquePdfPath } from '../src/reports/export-pdf.ts'

let root: string
let out: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'report-export-test-'))
  out = join(root, 'out')
  mkdirSync(out)
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

const day = new Date(2026, 2, 5, 12)
const base = { title: 'Weekly Report', markdown: 'Hello', date: day, kind: 'done', id: 'run-1' }

/** Stands in for the WebKit helper. */
const fakeRender = async (_html: string, pdf: string) => writeFileSync(pdf, '%PDF-1.4\nfake')

describe('renderReportHtml', () => {
  test('draws headings, links, GFM tables and the metadata header', () => {
    const html = renderReportHtml({ ...base, markdown: '## Costs\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n[site](https://example.invalid) [mail](mailto:a@example.invalid)' })
    expect(html).toContain('<h2>Costs</h2>')
    expect(html).toContain('<thead>')
    expect(html).toContain('<td>1</td>')
    expect(html).toContain('href="https://example.invalid"')
    expect(html).toContain('href="mailto:a@example.invalid"')
    expect(html).toContain('HOBKIN REPORT · done')
    expect(html).toContain('March 5, 2026')
    expect(html).toContain('Weekly Report')
    expect(html).toContain('run-1')
    expect(html).toContain('@page')
  })

  test('escapes raw HTML in the body and in the metadata', () => {
    const html = renderReportHtml({ ...base, title: '<script>t()</script>', id: '"><img src=x>', kind: '<b>', markdown: '<script>alert(1)</script>\n\nText <img src=x onerror=alert(2)>' })
    expect(html).not.toContain('<script')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<b>')
    expect(html).toContain('&lt;script&gt;')
  })

  test('drops links that are not web or mail', () => {
    const html = renderReportHtml({ ...base, markdown: '[a](javascript:alert(1)) [b](file:///etc/passwd) [c](data:text/html,x) [d](/relative) ![e](file:///tmp/x.png)' })
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('file:')
    expect(html).not.toContain('data:text')
    expect(html).not.toContain('href="/relative"')
  })

  test('draws a fold open, under its summary', () => {
    const html = renderReportHtml({ ...base, markdown: '<details>\n<summary>More detail</summary>\n\nInside **words**\n\n</details>' })
    expect(html).toContain('More detail')
    expect(html).toContain('<strong>words</strong>')
    expect(html).not.toContain('&lt;details')
  })
})

describe('uniquePdfPath', () => {
  test('makes a kebab-case name with the day', () => {
    expect(uniquePdfPath('  Café: Costs / Q1!  ', day, out)).toBe(join(out, 'cafe-costs-q1-2026-03-05.pdf'))
    expect(uniquePdfPath('../../..', day, out)).toBe(join(out, 'hobkin-report-2026-03-05.pdf'))
    expect(uniquePdfPath('a'.repeat(200), day, out)).toBe(join(out, `${'a'.repeat(64)}-2026-03-05.pdf`))
  })

  test('creates the folder', () => {
    const nested = join(out, 'new', 'folder')
    uniquePdfPath('x', day, nested)
    expect(existsSync(nested)).toBe(true)
  })

  test('counts up past names already taken, dangling links included', () => {
    writeFileSync(join(out, 'x-2026-03-05.pdf'), 'one')
    symlinkSync(join(out, 'nowhere'), join(out, 'x-2026-03-05-2.pdf'))
    expect(uniquePdfPath('x', day, out)).toBe(join(out, 'x-2026-03-05-3.pdf'))
  })
})

describe('exportReportPdf', () => {
  const request = () => ({ root, id: 'run-1', title: 'Weekly Report', markdown: '# Hi', at: day.toISOString(), kind: 'done', outputDir: out, renderHtmlToPdf: fakeRender })

  test('writes the PDF, keeps the HTML private and leaves no temporary file', async () => {
    let htmlFile = ''
    let mode = 0
    const result = await exportReportPdf({
      ...request(),
      renderHtmlToPdf: async (html, pdf) => {
        htmlFile = html
        mode = statSync(html).mode & 0o777
        expect(readFileSync(html, 'utf8')).toContain('Weekly Report')
        await fakeRender(html, pdf)
      },
    })
    expect(result).toEqual({ path: join(out, 'weekly-report-2026-03-05.pdf'), bytes: 13 })
    expect(mode).toBe(0o600)
    expect(existsSync(htmlFile)).toBe(false)
    expect(readdirSync(out)).toEqual(['weekly-report-2026-03-05.pdf'])
  })

  test('two exports at once take two names', async () => {
    const results = await Promise.all([exportReportPdf(request()), exportReportPdf(request())])
    expect(results.map((result) => result.path).sort()).toEqual([join(out, 'weekly-report-2026-03-05-2.pdf'), join(out, 'weekly-report-2026-03-05.pdf')])
    expect(readdirSync(out)).toHaveLength(2)
  })

  test('cleans up when the render fails or gives no PDF', async () => {
    let htmlFile = ''
    const failing = exportReportPdf({ ...request(), renderHtmlToPdf: async (html, pdf) => { htmlFile = html; writeFileSync(pdf, '%PDF-half'); throw new Error('boom') } })
    await expect(failing).rejects.toThrow('boom')
    await expect(exportReportPdf({ ...request(), renderHtmlToPdf: async (_html, pdf) => writeFileSync(pdf, 'not a pdf') })).rejects.toThrow('PDF')
    await expect(exportReportPdf({ ...request(), renderHtmlToPdf: async () => {} })).rejects.toThrow('PDF')
    expect(existsSync(htmlFile)).toBe(false)
    expect(readdirSync(out)).toEqual([])
  })

  test('takes only an absolute .pdf output path, and never overwrites it', async () => {
    for (const outputPath of ['relative.pdf', join(out, 'x.txt'), join(out, 'x\0.pdf')]) {
      await expect(exportReportPdf({ ...request(), outputPath })).rejects.toThrow('.pdf')
    }
    const chosen = join(out, 'chosen.pdf')
    expect((await exportReportPdf({ ...request(), outputPath: chosen })).path).toBe(chosen)
    writeFileSync(chosen, 'mine')
    await expect(exportReportPdf({ ...request(), outputPath: chosen })).rejects.toThrow('already exists')
    expect(readFileSync(chosen, 'utf8')).toBe('mine')
    expect(readdirSync(out)).toEqual(['chosen.pdf'])
  })

  test.skipIf(process.platform !== 'darwin')('makes a real multi-page PDF with WebKit', async () => {
    const paragraphs = Array.from({ length: 120 }, (_, i) => `Paragraph ${i + 1}: the quick brown fox jumps over the lazy dog, again and again.`)
    const markdown = ['## Summary', '| Name | Value |\n|---|---|\n| alpha | 1 |', '```\nconst x = 1\n```', ...paragraphs].join('\n\n')
    const { renderHtmlToPdf: _fake, ...real } = request()
    const result = await exportReportPdf({ ...real, markdown })
    const pdf = readFileSync(result.path)
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    expect(result.bytes).toBe(pdf.byteLength)
    const pages = pdf.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) ?? []
    expect(pages.length).toBeGreaterThan(1)
    expect(readdirSync(out)).toHaveLength(1)
    // For looking at the result by hand.
    if (process.env.KEEP_REPORT_PDF) writeFileSync(process.env.KEEP_REPORT_PDF, pdf)
  }, 240_000)
})
