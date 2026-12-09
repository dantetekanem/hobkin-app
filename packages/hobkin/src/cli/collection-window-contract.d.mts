export interface CollectionDestination {
  integration: string; screen: string; collection: string; project: string | null; order: 'oldest' | 'newest';
}
export type OpenCollectionAction = {kind: 'open-collection'} & CollectionDestination;
export interface CollectionView { screen:'integration-screen'; revision:number; visible:true; focus:null; overlay:null; selection:null; overlayStack:[]; collection:CollectionDestination }
export function isCollectionAction(value:unknown): value is OpenCollectionAction;
export function matchesCollectionReceipt(action:unknown, receipt:unknown): receipt is CollectionDestination;
export function isCollectionView(value:unknown): value is CollectionView;
