import { isLesson, type Lesson } from './lessons.ts'
import type { Opportunity } from './observe.ts'

export class TipSession {
  readonly seen: Set<Lesson>
  readonly used: Set<Lesson>
  private readonly spent = new Set<string>()
  private readonly promptedSubjects = new Map<Lesson, string>()
  current: Opportunity | null = null

  constructor(seen: readonly Lesson[], used: readonly Lesson[]) {
    this.seen = new Set(seen)
    this.used = new Set(used)
  }

  observe(options: readonly Opportunity[], quiet: boolean): Opportunity | null {
    const reading = this.current
    let winner: Opportunity | undefined
    for (const option of options) {
      const token = JSON.stringify([option.lesson, option.key])
      if (!this.spent.has(token) && !this.seen.has(option.lesson) && !this.used.has(option.lesson)) winner ??= option
      this.spent.add(token)
    }
    if (!quiet) {
      this.current = null
    } else if (reading) {
      const stillEligible = options.some(option => option.lesson === reading.lesson && option.key === reading.key)
      if (!stillEligible) this.current = null
    } else if (winner) {
      this.seen.add(winner.lesson)
      if (winner.subject) this.promptedSubjects.set(winner.lesson, winner.subject)
      this.current = winner
    }
    return this.current
  }

  practice(lesson: Lesson, subject?: string): void {
    if (this.current?.lesson === lesson) this.current = null
    const prompted = this.promptedSubjects.get(lesson)
    // After a reload, or for controls without an attributable subject, independent use is unknown.
    if (!this.seen.has(lesson) || (prompted && subject && prompted !== subject)) this.used.add(lesson)
  }

  end(presentation: Opportunity): void {
    if (presentation === this.current) this.current = null
  }
}

export function openSession(home: string | null): TipSession {
  try {
    const data = home && JSON.parse(localStorage.getItem(`hobkin-tips:2:${home}`) ?? 'null')
    if (Array.isArray(data?.seen) && Array.isArray(data.used)) return new TipSession(data.seen.filter(isLesson), data.used.filter(isLesson))
  } catch { /* Storage is optional. */ }
  return new TipSession([], [])
}

export function saveSession(home: string | null, session: TipSession): void {
  try { if (home) localStorage.setItem(`hobkin-tips:2:${home}`, JSON.stringify({ seen: [...session.seen], used: [...session.used] })) } catch { /* Session only. */ }
}
