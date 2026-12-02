import { useSettings } from '@/features/settings/store.ts'
import { petKey } from './custom-pet.ts'
import { characterPet, type PetChoice } from './pets.ts'

/** What the user chose in Settings (spec 047): one of the four pets, or No Pet. */
export function usePetChoice(): PetChoice {
  return useSettings((state) => state.pet)
}

export function usePetDesign(choice: PetChoice) {
  return useSettings(state => state.customPets.find(p => petKey(p) === choice))
}

/** The pet to draw where a character is needed: the chosen pet, or Ears when No Pet is chosen. */
export function usePet() {
  return characterPet(usePetChoice())
}
