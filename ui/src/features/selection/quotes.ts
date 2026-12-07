import { create } from 'zustand'

/**
 * Slices of text the user chose to comment on (_specs/094-selection-comments). Each waits above the message box it
 * goes to, as a report chosen to discuss does, and goes with the next message sent from there as a Markdown quote,
 * once. A message that does not go takes its quotes back.
 */

/** One slice: its words, and where it was picked when that is not the conversation it goes to. */
export interface Quote {
  id: string
  text: string
  from: string | null
}

/** Where quotes go: `main` for hobkin's main conversation, or an agent's talk box by the agent's id (`hobkin:<id>`). */
export type QuoteTarget = string

/** The longest slice kept whole, and how many wait for one box at most. The oldest goes first. */
export const LONGEST_QUOTE = 3000
export const MOST_QUOTES = 6

interface QuotesState {
  byTarget: Readonly<Record<QuoteTarget, readonly Quote[]>>
}

export const useQuotes = create<QuotesState>(() => ({ byTarget: {} }))

const NONE: readonly Quote[] = []

/** The quotes waiting for a box. */
export const quotesOf = (state: QuotesState, target: QuoteTarget): readonly Quote[] => state.byTarget[target] ?? NONE

/** A slice as a quote is kept: its lines without the space around them, and cut to LONGEST_QUOTE. */
export function sliceText(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').replace(/ /g, ' ').split('\n').map((line) => line.trimEnd())
  const whole = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return whole.length > LONGEST_QUOTE ? `${whole.slice(0, LONGEST_QUOTE).trimEnd()} …` : whole
}

function setQuotes(target: QuoteTarget, quotes: readonly Quote[]): void {
  useQuotes.setState(({ byTarget }) => {
    const next = { ...byTarget }
    if (quotes.length) next[target] = quotes
    else delete next[target]
    return { byTarget: next }
  })
}

/** Adds a slice for `target`'s next message. The same words twice are kept once. */
export function addQuote(target: QuoteTarget, text: string, from: string | null): Quote | null {
  const words = sliceText(text)
  if (!words) return null
  const now = quotesOf(useQuotes.getState(), target).filter((quote) => quote.text !== words)
  const quote: Quote = { id: crypto.randomUUID(), text: words, from }
  setQuotes(target, [...now, quote].slice(-MOST_QUOTES))
  return quote
}

export function dropQuote(target: QuoteTarget, id: string): void {
  setQuotes(target, quotesOf(useQuotes.getState(), target).filter((quote) => quote.id !== id))
}

/** Takes the quotes waiting for `target`, for the message being sent. */
export function takeQuotes(target: QuoteTarget): readonly Quote[] {
  const quotes = quotesOf(useQuotes.getState(), target)
  if (quotes.length) setQuotes(target, NONE)
  return quotes
}

/** Gives quotes back to `target` after a message that did not go, ahead of any picked meanwhile. */
export function restoreQuotes(target: QuoteTarget, quotes: readonly Quote[]): void {
  if (!quotes.length) return
  const meanwhile = quotesOf(useQuotes.getState(), target).filter((quote) => !quotes.some((back) => back.text === quote.text))
  setQuotes(target, [...quotes, ...meanwhile].slice(-MOST_QUOTES))
}

/**
 * The message with its quotes: each as a Markdown quote, after a line that says where it was picked when that is not
 * this conversation, then the user's words.
 */
export function withQuotes(quotes: readonly Quote[], words: string): string {
  if (!quotes.length) return words
  const blocks = quotes.map(({ text, from }) => {
    const quoted = text.split('\n').map((line) => (line.trim() ? `> ${line}` : '>')).join('\n')
    return from ? `${from}:\n${quoted}` : quoted
  })
  return [...blocks, words].filter(Boolean).join('\n\n')
}
