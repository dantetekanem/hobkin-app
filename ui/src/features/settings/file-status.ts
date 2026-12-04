import { create } from 'zustand'

export const useSettingsFileStatus = create<{ path: string | null; problem: string | null }>(() => ({ path: null, problem: null }))
