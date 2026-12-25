/**
 * A report as a PDF: its Markdown drawn as a print page in ink on white, and that page printed by the Mac's own
 * WebKit through a small Swift helper. The helper is compiled once and kept. No browser is involved.
 */
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants, lstatSync, mkdirSync } from 'node:fs'
import { copyFile, link, mkdir, mkdtemp, open, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { foldsOf, type ReportPart } from '#shared/reports/folds.ts'

export interface ReportDocument {
  title: string
  markdown: string
  date?: Date | string | number
  kind: string
  id: string
}

export type RenderHtmlToPdf = (htmlFile: string, pdfFile: string, cacheDir: string) => Promise<void>

export interface ExportReportPdfRequest extends Omit<ReportDocument, 'date'> {
  /** Where the compiled helper is kept, under `cache/report-pdf`. */
  root: string
  /** When the report was made. */
  at?: Date | string | number
  outputDir?: string
  outputPath?: string
  renderHtmlToPdf?: RenderHtmlToPdf
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (mark) => ESCAPES[mark]!)

const safeUrl = (url: string) => (/^(https?|mailto):/i.test(url.trim()) ? url : undefined)

function dayOf(value: Date | string | number | undefined): Date {
  const date = value === undefined ? new Date() : new Date(value)
  return Number.isNaN(date.getTime()) ? new Date() : date
}

const markdownOf = (text: string, key?: number) =>
  createElement(ReactMarkdown, { key, remarkPlugins: [remarkGfm], urlTransform: safeUrl, children: text })

/** A fold has nothing to open on paper, so it prints whole, under its summary. */
function drawn(parts: readonly ReportPart[]): ReactNode[] {
  return parts.map((part, index) =>
    part.kind === 'markdown'
      ? markdownOf(part.text, index)
      : createElement('section', { key: index }, createElement('h4', null, part.summary), ...drawn(part.parts)),
  )
}

const STYLE = `
@page { size: letter; margin: 0.65in; }
:root { color-scheme: light; }
* { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
html, body { margin: 0; padding: 0; background: #ffffff; color: #18181b; }
body { font: 11pt/1.55 'Space Grotesk', -apple-system, BlinkMacSystemFont, 'Helvetica Neue', sans-serif; overflow-wrap: anywhere; }
header { border-bottom: 1.5pt dotted #a1a1aa; padding-bottom: 12pt; margin-bottom: 16pt; }
.eyebrow { display: flex; justify-content: space-between; gap: 12pt; color: #52525b; font-size: 8pt; letter-spacing: 0.09em; text-transform: uppercase; font-family: 'JetBrains Mono', 'SF Mono', ui-monospace, Menlo, monospace; }
header h1 { margin: 8pt 0 0; font-size: 22pt; line-height: 1.2; letter-spacing: -0.02em; }
header::after { content: ''; display: block; width: 36pt; height: 2pt; margin-top: 10pt; background: #6d28d9; }
h1, h2, h3, h4 { line-height: 1.25; margin: 18pt 0 6pt; break-after: avoid; }
h1 { font-size: 17pt; } h2 { font-size: 14.5pt; } h3 { font-size: 12.5pt; } h4 { font-size: 11pt; }
p, ul, ol, table, pre, blockquote { margin: 0 0 9pt; }
ul, ol { padding-left: 18pt; }
a { color: #6d28d9; text-decoration: underline; text-underline-offset: 2pt; }
img { max-width: 100%; }
code, pre { font-family: 'JetBrains Mono', 'SF Mono', ui-monospace, Menlo, monospace; font-size: 9pt; }
pre { background: #f4f4f5; border-radius: 4pt; padding: 8pt 10pt; white-space: pre-wrap; break-inside: avoid; }
blockquote { border-left: 2pt solid #6d28d9; padding-left: 10pt; color: #52525b; margin-left: 0; break-inside: avoid; }
table { width: 100%; border-collapse: collapse; font-size: 9.5pt; }
thead { display: table-header-group; }
th { background: #f4f4f5; text-align: left; }
th, td { border: 0.75pt solid #d4d4d8; padding: 4pt 7pt; vertical-align: top; }
tr { break-inside: avoid; }
hr { border: 0; border-top: 1pt dotted #a1a1aa; margin: 14pt 0; }
footer { margin-top: 20pt; padding-top: 8pt; border-top: 1.5pt dotted #a1a1aa; color: #52525b; font: 8pt 'JetBrains Mono', 'SF Mono', ui-monospace, Menlo, monospace; break-inside: avoid; }
`

/** The whole print page. Raw HTML in the Markdown stays text, and only web and mail addresses stay links. */
export function renderReportHtml({ title, markdown, date, kind, id }: ReportDocument): string {
  const day = new Intl.DateTimeFormat('en-US', { dateStyle: 'long' }).format(dayOf(date))
  const body = renderToStaticMarkup(createElement('main', null, ...drawn(foldsOf(markdown))))
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'none'">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<header>
<div class="eyebrow"><span>HOBKIN REPORT · ${escapeHtml(kind)}</span><span>${escapeHtml(day)}</span></div>
<h1>${escapeHtml(title)}</h1>
</header>
${body}
<footer>Report ${escapeHtml(id)}</footer>
</body>
</html>
`
}

function taken(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** A name in `dir` (Downloads unless given) that no file has yet: the title, the user's own day, then `-2`, `-3`. */
export function uniquePdfPath(title: string, date: Date, dir = join(homedir(), 'Downloads')): string {
  const slug =
    title
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+/, '')
      .slice(0, 64)
      .replace(/-+$/, '') || 'hobkin-report'
  const two = (value: number) => String(value).padStart(2, '0')
  const name = `${slug}-${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
  mkdirSync(dir, { recursive: true })
  let path = join(dir, `${name}.pdf`)
  for (let number = 2; taken(path); number += 1) path = join(dir, `${name}-${number}.pdf`)
  return path
}

const SWIFT_SOURCE = `import AppKit
import WebKit

let arguments = CommandLine.arguments
guard arguments.count == 3 else { exit(64) }
let source = URL(fileURLWithPath: arguments[1])
let target = URL(fileURLWithPath: arguments[2])

func fail(_ message: String) -> Never {
    FileHandle.standardError.write((message + "\\n").data(using: .utf8)!)
    exit(1)
}

final class Printer: NSObject, WKNavigationDelegate {
    let web: WKWebView
    let window: NSWindow

    override init() {
        let configuration = WKWebViewConfiguration()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        configuration.websiteDataStore = .nonPersistent()
        let frame = NSRect(x: 0, y: 0, width: 612, height: 792)
        web = WKWebView(frame: frame, configuration: configuration)
        window = NSWindow(contentRect: frame.offsetBy(dx: -10000, dy: -10000), styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = web
        super.init()
        web.navigationDelegate = self
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let info = NSPrintInfo()
        info.paperSize = NSSize(width: 612, height: 792)
        info.topMargin = 46
        info.bottomMargin = 46
        info.leftMargin = 46
        info.rightMargin = 46
        info.horizontalPagination = .fit
        info.verticalPagination = .automatic
        info.isHorizontallyCentered = false
        info.isVerticallyCentered = false
        info.jobDisposition = .save
        info.dictionary()[NSPrintInfo.AttributeKey.jobSavingURL] = target
        let operation = webView.printOperation(with: info)
        operation.showsPrintPanel = false
        operation.showsProgressPanel = false
        operation.view?.frame = webView.bounds
        operation.runModal(for: window, delegate: self, didRun: #selector(printed(_:success:context:)), contextInfo: nil)
    }

    @objc func printed(_ operation: NSPrintOperation, success: Bool, context: UnsafeMutableRawPointer?) {
        if !success { fail("WebKit could not print the report.") }
        exit(0)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { fail(error.localizedDescription) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { fail(error.localizedDescription) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { fail("WebKit stopped while drawing the report.") }
}

NSApplication.shared.setActivationPolicy(.prohibited)
let printer = Printer()
DispatchQueue.main.asyncAfter(deadline: .now() + 30) { fail("Printing took longer than 30 seconds.") }
printer.web.loadFileURL(source, allowingReadAccessTo: source)
NSApplication.shared.run()
`

const run = promisify(execFile)

async function compiledHelper(cacheDir: string): Promise<string> {
  const digest = createHash('sha256').update(SWIFT_SOURCE).digest('hex').slice(0, 12)
  const binary = join(cacheDir, 'bin', `html2pdf-${digest}`)
  if (await stat(binary).then((found) => found.isFile(), () => false)) return binary

  await mkdir(dirname(binary), { recursive: true })
  const work = await mkdtemp(join(dirname(binary), '.build-'))
  try {
    const source = join(work, 'html2pdf.swift')
    const built = join(work, 'html2pdf')
    await writeFile(source, SWIFT_SOURCE)
    await run('/usr/bin/swiftc', ['-O', source, '-o', built], { timeout: 180_000 })
    await rename(built, binary)
  } finally {
    await rm(work, { recursive: true, force: true })
  }
  return binary
}

const printWithWebKit: RenderHtmlToPdf = async (htmlFile, pdfFile, cacheDir) => {
  const helper = await compiledHelper(cacheDir)
  await run(helper, [htmlFile, pdfFile], { timeout: 45_000, killSignal: 'SIGKILL' })
}

async function pdfBytes(file: string): Promise<number> {
  const handle = await open(file, 'r').catch(() => null)
  if (!handle) throw new Error('No PDF was made.')
  try {
    const head = Buffer.alloc(5)
    await handle.read(head, 0, 5, 0)
    if (head.toString() !== '%PDF-') throw new Error('What was made is not a PDF.')
    return (await handle.stat()).size
  } finally {
    await handle.close()
  }
}

/** Puts the finished file under its name in one step, and fails rather than replace a file already there. */
async function publish(from: string, to: string): Promise<void> {
  try {
    await link(from, to)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw error
    // A volume without hard links.
    await copyFile(from, to, constants.COPYFILE_EXCL)
  }
}

export async function exportReportPdf({
  root,
  id,
  title,
  markdown,
  at,
  kind,
  outputDir,
  outputPath,
  renderHtmlToPdf = printWithWebKit,
}: ExportReportPdfRequest): Promise<{ path: string; bytes: number }> {
  if (outputPath !== undefined && (!isAbsolute(outputPath) || !outputPath.endsWith('.pdf') || outputPath.includes('\0'))) {
    throw new Error('The output path must be a full path ending in .pdf.')
  }
  const date = dayOf(at)
  let path = outputPath ?? uniquePdfPath(title, date, outputDir)
  await mkdir(dirname(path), { recursive: true })

  const work = await mkdtemp(join(tmpdir(), 'hobkin-report-'))
  const partial = join(dirname(path), `.hobkin-export-${randomUUID()}.pdf`)
  try {
    const html = join(work, 'report.html')
    await writeFile(html, renderReportHtml({ title, markdown, date, kind, id }), { mode: 0o600 })
    await renderHtmlToPdf(html, partial, join(root, 'cache', 'report-pdf'))
    const bytes = await pdfBytes(partial)
    for (;;) {
      try {
        await publish(partial, path)
        return { path, bytes }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        if (outputPath !== undefined) throw new Error(`A file already exists at ${outputPath}.`)
        // Another export took the name while this one was drawing.
        path = uniquePdfPath(title, date, outputDir)
      }
    }
  } finally {
    await rm(work, { recursive: true, force: true })
    await rm(partial, { force: true })
  }
}
