interface Window {
  hobkinRecovery?: {
    reload?(): void
    status?(): 'starting' | 'ready' | 'window-error'
    record(phase: string, error: unknown): void
    fail(phase: 'startup' | 'window', error: unknown): void
    ready(): void
  }
}
