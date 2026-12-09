import type { ExperimentStartAction, ExperimentReceipt } from 'hobkin/src/cli/experiment-start-contract.mjs'

/** Only this native form can stage a reviewed experiment. No button dispatch is exposed. */
export const experimentForms = new WeakMap<HTMLElement, {
  stage(action: ExperimentStartAction, mayAct: () => boolean, ownerCurrent?: () => boolean): Promise<ExperimentReceipt | null>
}>()
