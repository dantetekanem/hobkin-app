import type { NoticeShell } from '@/lib/native.ts'
import { create } from 'zustand'
import type { NoticePermission } from './rules.ts'

/** What the Mac allows Hobkin's notifications, as the shell last said. Settings reads it (`NotificationsLine`). */
export const useNoticePermission = create<{ state: NoticePermission }>()(() => ({ state: 'unknown' }))

/** A background need must never show a permission dialog. Unknown is transient; skipped is off. */
export async function backgroundPermission(notices: Pick<NoticeShell, 'permission'>): Promise<boolean> {
  const state = await notices.permission(false)
  useNoticePermission.setState({ state })
  if (state === 'unknown') throw Error('The Mac has not answered yet.')
  return state === 'granted'
}
