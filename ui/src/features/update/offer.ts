import { toast } from 'sonner'
import { chooseUpdate, updateQuestion } from './release.ts'
import type { Offer } from './watch.ts'

/** Each callback keeps the offer it showed, never a newer one from the store. */
export function presentReleaseOffer(offer: Offer, toasterId: string) {
  const id = `update-offer:${offer.revision}`
  toast(updateQuestion, {
    id, toasterId, duration: Infinity,
    description: `Hobkin ${offer.version}`,
    action: { label: 'Update', onClick: () => void chooseUpdate(offer, 'update') },
    cancel: { label: 'Not now', onClick: () => void chooseUpdate(offer, 'decline') },
  })
  return () => { toast.dismiss(id) }
}
