interface CheckoutBinding { projectPath: string; head: string; fallback: string }
interface CheckoutInputs { projectPath: string; tree: string; head: string; version: string; configs: string[] }
interface CheckoutChecks { tests: string; models: string }

declare module 'hobkin/src/cli/work/offline-owner-view.mjs' {
  export function ownerReadiness(home: string, slug: string): Promise<{ ready: boolean } | null>
}
declare module 'hobkin/src/cli/work/offline-readiness.mjs' {
  export function offlineVerifier(options: {
    checkout: string
    owner: () => { epoch: string; home: string; app: { runtime: { directory: string } } } | null
    check: (binding: CheckoutBinding) => Promise<CheckoutChecks & { rollback: string }>
  }): (slug: string) => Promise<void>
}
declare module 'hobkin/src/cli/work/offline-checks.mjs' {
  export function verifyOfflineChecks(binding: CheckoutBinding, runner: (inputs: CheckoutInputs) => Promise<CheckoutChecks>): Promise<CheckoutChecks>
}
declare module 'hobkin/src/cli/work/offline-native.mjs' {
  export function nativeCheckoutRollback(binding: CheckoutBinding): Promise<string>
}
declare module 'hobkin/src/cli/work/offline-mac.mjs' {
  export function guestChecks(inputs: CheckoutInputs): Promise<CheckoutChecks>
}
