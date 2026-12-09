import type { DreamPatch, DreamSettings } from '../../../../../shared/protocol/dream.ts';
export function readOperatorDream(root: string): { revision: string; settings: DreamSettings };
export function applyOperatorDream(root: string, patch: DreamPatch, revision: string): DreamSettings;
export function requiresDreamConsent(patch: DreamPatch): boolean;
export function dreamConfigRevision(root: string): string;
export function isDreamConsentPatch(value: unknown): value is DreamPatch;
