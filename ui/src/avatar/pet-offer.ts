/** Non-content identity of an exact mounted generated-pet confirmation. */
export type PetOffer = {kind:'pet-use'|'pet-replace'; current():boolean}
export const petOffers = new WeakMap<Element,PetOffer>()
