interface Window {
  hobkinRecovery?: {
    record(phase: string, error: unknown): void
    fail(phase: 'startup' | 'window', error: unknown): void
    ready(): void
  }
}
