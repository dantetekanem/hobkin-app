import { DIRECTIONS_EDITOR_HELP, parseDirectionsEditorArgs, isDirectionsEditorAction, isDirectionsEditorReceipt, matchesDirectionsEditorReceipt } from './directions-editor-contract.mjs';
import { isPetsAction, isPetsReceipt, matchesPetsReceipt, parsePetsArgs, PETS_SETTINGS_HELP } from './pets-settings-contract.mjs';
import { isReadingsAction, isReadingsReceipt, matchesReadingsReceipt, parseReadingsArgs } from './readings-settings-contract.mjs';
import { isThemesAction, isThemesReceipt, matchesThemesReceipt, parseThemesArgs, THEMES_SETTINGS_HELP } from './themes-settings-contract.mjs';
import { isColorVerbsAction, isColorVerbsReceipt, matchesColorVerbsReceipt, parseColorVerbsArgs, COLOR_VERBS_SETTINGS_HELP } from './color-verbs-settings-contract.mjs';
import { STRUCTURED_HELP } from './structured-preferences.mjs';

export const PRESENTATION_SETTINGS_HELP = `  ${PETS_SETTINGS_HELP}\n  ${THEMES_SETTINGS_HELP}\n  ${COLOR_VERBS_SETTINGS_HELP}\n  open stats | stats open | show\n  subscriptions show | expand | collapse\n  open about | about open | link author|website (focus only)\n  Unversioned tool-color and working-verbs commands hand off to the named native editor; they do not save changes.\n  ${STRUCTURED_HELP}\n  ${DIRECTIONS_EDITOR_HELP}\n  Each command accepts --json. Readings require their mounted owner; no provider checks or external links are started.\n`;
export const presentationNouns = Object.freeze(['pets', 'themes', 'tool-color', 'working-verbs', 'stats', 'subscriptions', 'about', 'directions-editor']);
export function parsePresentationArgs(noun, args) {
  if (!presentationNouns.includes(noun)) throw Error('Unknown presentation settings command.');
  const words = [...args]; const json = words.at(-1) === '--json'; if (json) words.pop();
  if (!words.length || (words.length === 1 && ['help','--help','-h'].includes(words[0]))) return {help:true};
  const action = noun === 'directions-editor' ? parseDirectionsEditorArgs(words) : noun === 'pets' ? parsePetsArgs(words) : noun === 'themes' ? parseThemesArgs(words) : noun === 'tool-color' || noun === 'working-verbs' ? parseColorVerbsArgs(noun, words) : parseReadingsArgs(noun, words).action;
  if (!isPresentationAction(action)) throw Error('Invalid presentation settings action.');
  return {action,json};
}
export function isPresentationAction(action) {
  return isDirectionsEditorAction(action) || isPetsAction(action) || isReadingsAction(action) || isThemesAction(action) || isColorVerbsAction(action);
}
export function isPresentationReceipt(receipt) {
  return isDirectionsEditorReceipt(receipt) || isPetsReceipt(receipt) || isReadingsReceipt(receipt) || isThemesReceipt(receipt) || isColorVerbsReceipt(receipt);
}
export function isPresentationView(view) {
  const fields = ['screen','revision','visible','focus','overlay','selection','presentation'];
  if (!view || typeof view !== 'object' || Array.isArray(view) || Object.keys(view).length !== fields.length || !fields.every(key=>Object.hasOwn(view,key)) || !Number.isSafeInteger(view.revision) || view.revision<0 || view.focus!==null || view.overlay!==null || view.selection!==null || !isPresentationReceipt(view.presentation)) return false;
  const applied = view.presentation.status === 'applied';
  return view.visible === applied && view.screen === (applied ? 'presentation-settings' : 'unavailable');
}
export function matchesPresentationView(action, view) {
  if (!isPresentationView(view)) return false;
  return matchesDirectionsEditorReceipt(action,view.presentation) || matchesPetsReceipt(action,view.presentation) || matchesReadingsReceipt(action,view.presentation) || matchesThemesReceipt(action,view.presentation) || matchesColorVerbsReceipt(action,view.presentation);
}
export function presentationNavigatesSettings(action) {
  return isPetsAction(action) || isThemesAction(action) || isColorVerbsAction(action);
}
