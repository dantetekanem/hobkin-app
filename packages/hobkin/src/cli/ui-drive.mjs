import {isShortcutSheetAction,matchesShortcutSheet} from './shortcut-sheet-contract.mjs';
import { isCatalogRead, matchesCatalogRead } from './catalog-read.mjs';
import { resolveDataRoot } from './migration/admission.mjs';
import { parseSkillsDrive, isSkillsDriveAction, matchesSkillsDrive } from './skills-drive-contract.mjs'
import { parseExtensionsDrive, isExtensionsDriveAction, matchesExtensionsDrive } from './extensions-command.mjs'
import { parseMemoryDrive, isMemoryDriveAction, matchesMemoryDrive } from './memory-drive-contract.mjs'
import { parseMemoryNowDrive, isMemoryNowDriveAction, matchesMemoryNowDrive } from './memory-now-drive-contract.mjs'
import { EXTENSIONS_DRIVE_HELP } from './extensions-command.mjs'
import { SKILLS_DRIVE_HELP } from './skills-drive-contract.mjs'
import { MEMORY_DRIVE_HELP } from './memory-drive-contract.mjs'
import { MEMORY_NOW_DRIVE_HELP } from './memory-now-drive-contract.mjs'
import { parseModelPickerArgs, matchesModelPickerView, MODEL_PICKER_HELP } from './model-picker-window-contract.mjs';
import { parseSetupControlsArgs, matchesSetupControlsView, SETUP_CONTROLS_HELP } from './setup-controls-contract.mjs';
import { parseSetupMacArgs, matchesSetupMacView, SETUP_MAC_HELP } from './setup-mac-contract.mjs';
import { parseSetupSigninArgs, matchesSetupSigninView, SETUP_SIGNIN_HELP } from './setup-signin-contract.mjs';
import { parseSetupSuggestionsArgs, matchesSetupSuggestionsView, SETUP_SUGGESTIONS_HELP } from './setup-suggestions-contract.mjs';
import { parseBackupWindow, matchesBackupWindow } from './backup-window-contract.mjs';
import { parseComputeRemove, matchesComputeRemove } from './compute-remove-contract.mjs';
import { parseAgentNewArgs, matchesAgentNewWindow } from './agent-new-window-contract.mjs';
import { parseMcpWindowArgs, matchesMcpWindow } from './mcp-window-contract.mjs';
import { isPresentationAction, matchesPresentationView, presentationNouns, parsePresentationArgs } from './presentation-settings-contract.mjs';
import { matchesAutoresearchLaunch } from './autoresearch-launch-contract.mjs';
import { isAutoresearchDetail, matchesAutoresearchReceipt } from './autoresearch-window-contract.mjs';
import { PROOF_OPEN_USAGE, parseProofOpen, matchesProofWindow } from './proof/window-contract.mjs';
import {parseReviewDetailArgs,isReviewDetailAction,matchesReviewDetail,REVIEW_DETAIL_HELP} from './review-detail-contract.mjs';
import { parseReviewJourneyArgs,isReviewJourneyAction,matchesReviewJourney,REVIEW_JOURNEY_HELP } from './review-journey-contract.mjs';
import { parseReviewWorkspaceArgs,isReviewWorkspaceAction,matchesReviewWorkspace } from './review-workspace-contract.mjs';
import {parseOpenYoloArgs,isYoloWindowAction,projectYoloWindowView} from './work/yolo-window-contract.mjs';
import { parseOpenGoalArgs,isUiDriveGoalWindowAction } from './work/goal-window-contract.mjs';
import { goalWindowView } from './work/goal-window-view.mjs';
import { parseOpenProjectArgs, isUiDriveProjectWindowAction } from './work/project-window-contract.mjs';
import { projectWindowView } from './work/project-window-view.mjs';
import { parseVoiceWindow, matchesVoiceWindow, matchesVoiceFocusView } from './voice-window-contract.mjs';
import { matchesBrowserChromeView, formatBrowserChrome } from './browser-chrome-contract.mjs';
import { isRoutineExactAction, matchesRoutineExact } from './routine-exact-contract.mjs'
import { isRoutineOutcomeAction, matchesRoutineOutcomeView } from './routine-outcome-contract.mjs';
import { isBriefingAction, isBriefingView } from './report-briefing-contract.mjs';
import { parseNativeWindow, matchesNativeWindow, WINDOW_HELP } from './native-window-contract.mjs';
import { parseAlertsWindow, isAlertWindowView, matchesAlertWindowReceipt, ALERTS_HELP } from './alerts-window-contract.mjs';
import { parseUpdateWindow, isUpdateWindowView, matchesUpdateWindowReceipt, UPDATE_HELP } from './update-window-contract.mjs';
import { isWorkflowTargetAction, matchesWorkflowTarget, matchesSpotlightWorkflowReceipt, isWorkflowTargetId } from './workflow-target-contract.mjs';
import { isRoutineDefinitionAction } from './routine-definition-contract.mjs';
import { isRoutineWindowAction, routineReceiptView } from './routine-window-contract.mjs';
import { isActionWindowAction, matchesActionWindow, parseActionWindow } from './action-window-contract.mjs';
import { canvasControls, isCanvasToolbarAction, matchesCanvasToolbar } from './canvas-window-contract.mjs';
import { isHomeChoiceView, isHomeGuideView, isHomeWindowView } from './home-window-contract.mjs';
import { isBrowseReportsAction, matchesBrowseReports } from './report-browse-contract.mjs';
import { filePath, isFileWindowAction, matchesFileWindow, matchesLinkWindow } from './file-window-contract.mjs';
import { isQuestionWindowAction, isQuestionWindowView, matchesQuestionWindowReceipt } from './question-window-contract.mjs';
import { CHAT_HELP, parseChatWindow, isChatWindowAction, matchesChatWindow } from './chat-window-contract.mjs';
import { historyWindowId, isHistoryWindowAction, matchesHistoryWindow } from './history-window-contract.mjs';
import { isCollectionAction, isCollectionView, matchesCollectionReceipt } from './collection-window-contract.mjs';
import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { isUiDriveSettingsAction, projectSettingsWindowView, settingsSection } from './settings-window-client.mjs';
import { parseOpenWorkArgs, isUiDriveWorkAction, projectWorkWindowView } from './work/window-contract.mjs';
import { parseSetupProjectArgs, matchesSetupProjectView } from './work/setup-project-window-contract.mjs';
import { parseOpenLudicrousArgs, isUiDriveLudicrousAction, projectLudicrousWindowView } from './ludicrous/window-contract.mjs';
import { isReportPart, isReportWindowId, isUiDriveReportAction, isUiDriveReportView, matchesReportReceipt } from './report-window-contract.mjs';
import { parseLayoutArgs, projectLayoutWindowView, LAYOUT_HELP, formatLayout } from './layout/window-contract.mjs';

const screens = ['home', 'reports', 'routines', 'actions', 'reviews', 'work', 'settings', 'integrations', 'yolo'];
const entityTargets = ['agent', 'digest', 'project', 'proof', 'review', 'canvas', 'report', 'routine', 'integration'];
const targets = ['mind', 'world', 'spotlight', 'shortcuts', ...entityTargets];
// Keep these read-only enums in lockstep with the closed shared v1 protocol.
const overlays = ['setup', 'tour', 'voice', 'veil', 'dialog', 'menu', 'submenu', 'popover', 'select', 'spotlight', 'closing-spotlight', 'native-browser', 'detail', 'shortcuts', 'finder', 'question', 'detail-workload', 'detail-queue', 'detail-new-project', 'detail-discover', 'detail-decided'];
const observedTabs = [...screens, 'numbers'];
const entityKinds = [...entityTargets, 'action'];
const observedControls = ['reports-show-all', 'reports-show-unread', 'report-full'];
const panes = ['chat', 'dock', 'canvas', 'agent'];
const keys = ['Escape', 'Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Space'];
const directions = ['up', 'down', 'left', 'right'];
const gestures = ['click', 'choose', 'type', 'press', 'scroll', 'hover', 'drag', 'context-open', 'context-choose'];
const effects = ['menu-choose', 'choose', 'text-select', 'search', 'back', 'leave', 'menu-close', 'type', 'press', 'hover', 'scroll', 'drag', 'context-open', 'context-choose', 'context-close', 'integration-menu'];
const uiOps = ['history-back', 'state', 'read', 'back', 'forward', 'trail', 'leave', 'focus', 'search', 'context-close', ...gestures];
const menuIds = ['screens','agents','dock','canvas'];
const menuOps = ['list', 'open', 'choose', 'close'];
export const UI_DRIVE_HELP = `${MODEL_PICKER_HELP}\n${SETUP_CONTROLS_HELP}${SETUP_MAC_HELP}\n${SETUP_SIGNIN_HELP}\n${SETUP_SUGGESTIONS_HELP}\n${WINDOW_HELP}${ALERTS_HELP}${UPDATE_HELP}${REVIEW_JOURNEY_HELP}${REVIEW_DETAIL_HELP}${SKILLS_DRIVE_HELP}  ${EXTENSIONS_DRIVE_HELP}${MEMORY_DRIVE_HELP}  ${MEMORY_NOW_DRIVE_HELP}
  reviews view|graph|focus|outline|finder|shortcuts|seen|wire OP [VALUE ...] --id ID --head SHA --layer ITEM [--json]  local mounted review only
  home show [--json]  read the mounted Home board without running widgets
  open voice | voice status|start|end|pause|resume|cancel|interrupt|retry|settings|companion PRESET [--json]  native Voice Mode; open is preview-only; use the offered control after opening
  voice settings get|set FIELD VALUE --version VERSION|focus FIELD [--json]  stored choices or human-only credential setup; see voice settings --help
  home tour show|open|next|back|skip|done [--json]  use the native tour when its control is visible (open from Settings)
  home tip show|close [--json]  inspect/close an offered Tip (no native manual open)
  home choose REF [--json]  activate a currently offered native Home control
  ui state [--json] [--home directory]  show the live Hobkin window state
  ui read [--within REF] [--json] [--home directory]  inspect visible controls without focusing the window
  ui click REF [--json] [--home directory]  activate a visible reviewed navigation-only ref (not arbitrary clicks)
  open ${screens.join('|')} [--json] [--home directory]  navigate the live window and report its acknowledged destination
  menu list | open screens|agents|dock|canvas | choose REF | close  inspect reviewed window rows
  ui back | trail [N] | leave  traverse window history, jump to breadcrumb N, or leave the current surface
  ui focus ${panes.join('|')}  focus a supported pane
  ${PROOF_OPEN_USAGE}  navigate exact native proof; no checker is started
  open shortcuts [--scope general]  display Settings > Keys > All Shortcuts (first open settings --section keyboard)
  ui shortcuts read|close  read or close the displayed native sheet; never navigates or opens Settings
  open shortcuts --scope review --id ID --head SHA --layer ITEM  current prepared review; use reviews shortcuts read|close with the same identity
  open spotlight | ui search TEXT  inspect the rendered results
    ui choose REF open (or menu choose REF) navigates; tips are read-only and workflow rows focus Run for your click
    ui press Escape --within REF cancels Spotlight using its Search control
  open TARGET [ID]  named app destinations only; availability is checked in the window
    Without ID: mind, world; with ID: ${entityTargets.filter(target=>target!=='review').join(', ')}
  open work --section discovery [--item SLUG] | open work --new-project  read or focus the native surface; use Open… in the window for its OS chooser
  open setup --projects-folder [--stage PATH | --suggest PATH | --cancel]  only the currently offered setup folder question; leave Send to the human
  open setup --projects [--pick PATH on|off | --cancel]  only currently offered exact child bubbles; leave Continue to the human
  open work --section workload --item autoPick  focus the existing switch; work auto on|off explicitly stores the global choice, not a Work start
  open world [--island PROJECT [--worker ID --started-at ISO]] | open project SLUG [--section SECTION | --goal GOAL [--planner]]
  open tiers  open the native Tiers dialog; choose or cancel there, no setting saved
  open project SLUG --section waiting|merged|readiness --inspect | --follow REF --row ROW --target TARGET  inspect or focus an exact native review/PR from the already selected project; human handoff, nothing opened
  open yolo [--project SLUG] [--readiness | --rule KEY | --inspect | --follow REF] [--json]  inspect or follow a visible control without starting Work
  open work [--tab work|reviews|statistics] [--project SLUG|--all-projects] [--section ID] [--item ID] [--part summary|details|try-it|proof|review|pr|preview|all-projects|response|dismiss-response|close] [--run ID] [--head SHA] [--order ORDER] [--days N --chart C --from D --to D --follow|--return]
    Queue parts: preview (on-page rows), all-projects (temporary sheet filter), response / dismiss-response (offered queue/row notice), close (close open queue sheet).
    Finished proof requires exact run and full head; review/PR focus their native handoff only.
    An expiring confirmed change handoff uses --part action --verb VERB --version HASH --expires TIME. Reply/ask handoffs may add --draft TEXT to fill an empty native unsent reply.
  open backup NAME --identity ID [--cancel]  select or cancel exact native backup dialog; confirmation remains human-only
  open compute-remove NAME --pairing ID [--cancel]  open or cancel exact paired machine removal preview in External compute; Confirm removal remains human-only
  open agent-new [--cancel]  open or cancel the native New agent form without submitting or starting an agent
  open integrations --server NAME [--close | --remove [--cancel]]  open exact live Pi MCP server detail or arm/cancel two-step removal
  open settings [--section ID]  open live Settings and optionally focus a reviewed section
  settings close|back | settings sound preview [--json]  exact recorded return or explicit preview
  open ludicrous [--project SLUG] [--run ID] [--source preflight|run] [--phase PHASE] [--new-project [--cancel]]  open without approving work
  open agent KIND:ID [--step STEP | --step-open STEP | --step-fold STEP | --saved-step STEP | --saved-open STEP | --entry-detail [RUN/]ENTRY | --entry-more [RUN/]ENTRY | --newest | --earlier | --skills | --schedules | --expand-all | --collapse-all | --child CHILD | --files-open TURN | --files-fold TURN]  navigate exact native activity; expand/collapse all uses the window-wide block control
  open autoresearch ID [--all | --fewer | --return | --resume]  inspect exact durable dashboard; Resume focuses native control, never submits
  open canvas --owner main|durable:ID  focus existing Canvas without changing its content
  canvas show|draw|read|save|close|guide [--hobkin ID]  existing content commands (not window toolbar actions)
  canvas status --owner main|durable:ID  read mounted toolbar availability
  canvas action --owner main|durable:ID --control CONTROL --revision REV  dispatch visible native handler or report human handoff
  canvas focus --owner main|durable:ID --pane conversation|canvas  focus an exact pane
  open file PATH [--system]  preview an exact visible file link; system-open requires the human in the window
${CHAT_HELP}  open history [ID] | ui history-back  open a read-only earlier transcript or return to the native list
  actions review ID | link ID ORDINAL  focus exact native Review/PR/link control; human handoff only\n  actions discuss ID | local-test ID [--refresh|--back|--guide 1|2]  attach unsent context, or inspect/refresh/close the optional preview; guide focuses the displayed file link
  open actions --item ID [--part local-test]  open exact waiting card; answer/dismiss have separate confirmed routes
  After a local-test guide is focused, open file PATH opens the displayed native guide in Hobkin; preview never starts the server.
  open report ID --saved-inspect | --saved-focus REF | --saved-toggle REF  inspect and navigate the already open saved branch
  open report ID [--part full|short | --saved-run | --back]  select the exact published report, its saved run, or return from that run
  open reports --briefing  inspect the native Reports Briefing
  open reports --inspect | --unread | --clear-unread | --kind all|scheduled|done|catch-up | --category KEY | --clear-category | --title TEXT | --clear-title | --routine ID | --clear-routine | --more  browse native Reports; a category shows routines, --title also searches what each report found, and routine scope enters from the open Routine detail
  open report ID --inspect | --newer | --older | --close | --fold N | --discuss  inspect or interact with the exact current reader
  open report ID --delete | --undo  stage deletion of the current report reader or undo its latest pending delete before the eight-second deadline
  open integration ID [--screen ID]  open an exact current integration screen (omit screen only when unambiguous)
  ui choose REF open|select|expand|collapse | type REF FILTER | press KEY --within REF | scroll REF up|down | hover REF
    Select an offered text-block ref to highlight its entire visible plain published Report paragraph; words stay in the window. Other text selections remain manual.
  ui context-open REF | context-choose REF | context-close (reviewed existing ellipsis/status surfaces; not arbitrary right-click)
    ui hover can point at Spotlight options or open an offered native status card; no generic mouse movement.
    Spotlight keys: Escape, Enter, ArrowUp, ArrowDown. Review code supports vertical scrolling and PageUp/PageDown within its exact ref.
    Only for reviewed mounted refs and shown choices; type replaces the Spotlight filter (maximum 256 characters), never composers or settings. These are semantic native actions, not raw input.
    ui drag FROM TO  perform the exact native layout operation for an offered pane edge or pane swap (semantic targets, not physical motion). An agent tab can join a mounted pane. Inspect the result with ui layout show. Ordinary screen tabs and free pointer-divider drags are user-only; use named layout resize/reset for reviewed divider changes.
    Forward history, other gesture values/keys/directions, and unimplemented destinations return unavailable.
${LAYOUT_HELP}  Window commands accept --json and --home directory. Protected actions require a human in the window.
`;
const timeoutMs = 8000;
const opaqueRef = value => typeof value === 'string' && value.length >= 1 && value.length <= 256 && !/[^\x21-\x7e]/.test(value);
const integrationId = /^[a-z][a-z0-9-]{0,31}$/;
const semanticId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const printable = (value, min, max) => typeof value === 'string' && value.length >= min && value.length <= max && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
const failures = new Set(['no-window', 'ambiguous-window', 'stale', 'unavailable', 'invalid', 'timeout']);

export const SETTINGS_DRIVE_HELP = `Usage: hobkin settings close|back [--json] [--home directory]
       hobkin settings sound preview [--json] [--home directory]
close|back returns to the exact screen recorded before Settings opened.
sound preview requests a preview from the mounted Sound tile.
`;

export function parseUiDrive(command, args) {
  if (command==='open' && args[0]==='shortcuts' || command==='ui' && args[0]==='shortcuts') {
    const words=args.slice(1);
    if(words.length===1&&['--help','-h','help'].includes(words[0]))return {help:true};
    if (command==='open' && words[0]==='--scope' && words[1]==='review') return parseReviewWorkspaceArgs('shortcuts',['open',...words.slice(2)]);
    if (command==='open' && words[0]==='--scope' && words[1]==='general') words.splice(0,2);
    const op=command==='open'?'open':words.shift();
    const json=words[0]==='--json'; if(json)words.shift();
    const action={kind:'shortcut-sheet',op};
    if(words.length || !isShortcutSheetAction(action) || command==='ui' && op==='open') throw Error('Use open shortcuts [--scope general], or ui shortcuts read|close.');
    return {action,json};
  }
  if (command==='settings') {
    const words=[...args];
    if ((words.length===2 && ['close','back'].includes(words[0]) && ['help','--help','-h'].includes(words[1])) || (words.length===3 && words[0]==='sound' && words[1]==='preview' && ['help','--help','-h'].includes(words[2]))) return {help:true};
    const json=words.at(-1)==='--json';if(json)words.pop();
    if(words.length===1 && ['close','back'].includes(words[0]))return {action:{kind:'close-settings'},json};
    if(words.length===2 && words[0]==='sound' && words[1]==='preview')return {action:{kind:'sound-preview'},json};
    throw Error('Expected settings close|back or settings sound preview.');
  }
  const resource=parseSkillsDrive(command,args)??parseExtensionsDrive(command,args)??parseMemoryNowDrive(command,args)??parseMemoryDrive(command,args);
  if(resource)return resource;
  if(command==='models') return args[0]==='picker'&&args.length===2&&['--help','-h','help'].includes(args[1])?{help:true}:parseModelPickerArgs(args);
  if(command==='setup') return args.length===1&&['help','--help','-h'].includes(args[0])?{help:true}:parseSetupMacArgs(args)??parseSetupControlsArgs(args)??(()=>{throw Error('Invalid setup command. Run hobkin setup --help.');})();
  if(command==='providers') return ['list','status','connect','controls','focus'].includes(args[0])&&args.length===2&&['--help','-h','help'].includes(args[1])?{help:true}:parseSetupSigninArgs(args);
  if (command === 'open' && args[0] === 'backup') return args.length === 2 && ['--help','-h','help'].includes(args[1]) ? {help:true} : parseBackupWindow(args.slice(1));
  if (command === 'open' && args[0] === 'compute-remove') return args.length === 2 && ['--help','-h','help'].includes(args[1]) ? {help:true} : parseComputeRemove(args.slice(1));
  if (command === 'open' && args[0] === 'agent-new') return args.length === 2 && ['--help','-h','help'].includes(args[1]) ? {help:true} : parseAgentNewArgs(args.slice(1));
  if (command === 'open' && args[0] === 'integrations' && args.includes('--server')) return parseMcpWindowArgs(args.slice(1));
  if (command === 'open' && args[0] === 'proof') return args.length === 2 && ['--help','-h','help'].includes(args[1]) ? {help:true} : parseProofOpen(args.slice(1));
  if (presentationNouns.includes(command)) return parsePresentationArgs(command,args);
  if (command==='open' && ['stats','about'].includes(args[0])) return args.length===2 && ['--help','-h','help'].includes(args[1]) ? {help:true} : parsePresentationArgs(args[0],['open',...args.slice(1)]);
  const review = parseReviewDetailArgs(command,args) ?? (command==='reviews'?parseReviewWorkspaceArgs(args[0],args.slice(1)):undefined) ?? parseReviewJourneyArgs(command,args);
  if (review) return review;
  if(command==='voice'||command==='open'&&args[0]==='voice') return ((command==='voice'&&args.length===1||command==='open'&&args.length===2)&&['--help','help','-h'].includes(args.at(-1)))?{help:true}:parseVoiceWindow(command,args);
  if (command === 'window') return parseNativeWindow(args);
  if (command === 'alerts' || command === 'open' && args[0] === 'alert') return parseAlertsWindow(command,args);
  if (command === 'update' || command === 'open' && args[0] === 'update') return parseUpdateWindow(command,args);
  if (command === 'home') {
    if (args.length === 1 && ['help','--help','-h'].includes(args[0])) return {help:true};
    if ((args[0] === 'tour' && ['show','open','next','back','skip','done'].includes(args[1]) || args[0] === 'tip' && ['show','close'].includes(args[1])) && (args.length===2 || args.length===3 && args[2]==='--json')) return {action:{kind:'home-guide',surface:args[0],op:args[1]},json:args.length===3};
    if (args[0] === 'choose' && opaqueRef(args[1]) && (args.length === 2 || args.length === 3 && args[2] === '--json')) return {action:{kind:'home-choose',ref:args[1]},json:args.length === 3};
    if (args[0] !== 'show' || args.length > 2 || (args.length === 2 && args[1] !== '--json')) throw Error('Usage: hobkin home show [--json]');
    return {action:{kind:'home-show'},json:args.length === 2};
  }
  if (command === 'actions' || command === 'open' && args[0] === 'actions' && args.includes('--item')) return parseActionWindow(command,args);
  if (command === 'chat') return parseChatWindow(command,args);
  if (command === 'open' && args[0] === 'prompt') return parseChatWindow(command,args.slice(1));
  const words = [...args];
  const help = ['help', '--help', '-h'];
  if (words.length === 1 && help.includes(words[0])) return { help: true };
  const operation = words.shift();
  if (operation === 'layout' && (command === 'ui' || command === 'agents')) {
    if (words.length === 1 && help.includes(words[0])) return { help: true };
    return parseLayoutArgs(command, words);
  }
  if (command==='open' && operation==='setup') return words.length===1&&help.includes(words[0])?{help:true}:parseSetupMacArgs(words)??parseSetupSuggestionsArgs(words)??parseSetupControlsArgs(words,true)??parseSetupProjectArgs(words);
  if (command==='open' && operation==='project' && words.includes('--goal')) return parseOpenGoalArgs([operation,...words]);
  if (command === 'open' && ['world','project'].includes(operation)) return parseOpenProjectArgs([operation,...words]);
  const valid = command === 'canvas' ? ['focus','status','action'] : command === 'open' ? [...screens, ...targets, 'ludicrous', 'file', 'history', 'autoresearch', 'tiers'] : command === 'menu' ? menuOps : uiOps;
  const invalid = hint => { throw Error(`Invalid ${command} command${hint ? `: ${hint}` : ''}. Run hobkin ${command} --help.`); };
  if (!valid.includes(operation)) invalid('unknown or missing operation');
  if (words.length === 1 && ['--help', '-h'].includes(words[0])) return { help: true };
  if (command === 'open' && operation === 'yolo') return parseOpenYoloArgs(words);
  if (command === 'open' && operation === 'work') return parseOpenWorkArgs(words);
  if (command === 'open' && operation === 'ludicrous') return parseOpenLudicrousArgs(words);
  const take = (check, hint) => {
    const value = words.shift();
    if (typeof value !== 'string' || value.startsWith('--') || value === '-h' || !check(value)) invalid(hint);
    return value;
  };
  const takeRef = () => take(opaqueRef, 'expected a visible control REF');
  const takeId = () => take(value => semanticId.test(value), 'expected a stable ID');
  const shell = (op, fields = {}) => ({ kind: 'shell', op, ...fields });
  let action;
  if (command === 'canvas') {
    if (words.shift() !== '--owner') invalid('expected --owner');
    const id = take(value => /^(?:main|durable:[0-9a-f]{8})$/.test(value), 'expected main or durable:ID');
    if (operation === 'focus') {
      if (words.shift() !== '--pane') invalid('expected --pane');
      const pane = take(value => ['conversation','canvas'].includes(value), 'expected conversation or canvas');
      action = shell('open-target', {target:'canvas',id,pane});
    } else if (operation === 'status') action={kind:'canvas-toolbar',op:'status',owner:id};
    else {
      if(words.shift()!=='--control')invalid('expected --control');
      const control=take(v=>canvasControls.includes(v),'expected a toolbar control');
      if(words.shift()!=='--revision')invalid('expected --revision');
      action={kind:'canvas-toolbar',op:'action',owner:id,control,revision:take(v=>/^[a-f0-9]{32}$/.test(v),'expected status revision')};
      if(!isCanvasToolbarAction(action))invalid('invalid canvas action');
    }
  } else if (command === 'open') {
    if (operation === 'tiers') action={kind:'tiers-window',op:'open'};
    else if (operation === 'autoresearch') {
      const id = take(value => /^(?:durable:)?[a-f0-9]{8}$/.test(value), 'expected an exact durable ID').replace(/^durable:/,'');
      action = shell('open-target', {target:'agent',id:`durable:${id}`,detail:{kind:'autoresearch-dashboard',id:'dashboard'}});
    } else if (operation === 'file') action = {kind:'open-file',path:take(filePath, 'expected an exact full or ~/ visible path'),system:false};
    else if (operation === 'history') action = words[0] && !words[0].startsWith('--') ? {kind:'history-window',op:'open',id:take(historyWindowId, 'expected an exact History ID')} : {kind:'history-window',op:'list'};
    else if (screens.includes(operation)) action = { kind: 'open', screen: operation };
    else if (operation === 'canvas') {
      if (words.shift() !== '--owner') invalid('canvas requires --owner main|durable:ID');
      const owner = take(value => /^(?:main(?::main)?|durable:[0-9a-f]{8})$/.test(value), 'expected main or durable:ID');
      action = shell('open-target', { target: 'canvas', id: owner === 'main:main' ? 'main' : owner });
    }
    else if (operation === 'report') action = { kind: 'open-report', id: take(isReportWindowId, 'expected an exact ID from hobkin reports list') };
    else if (operation === 'integration') action = shell('open-target', { target: operation, id: take(value => integrationId.test(value), 'expected an integration ID') });
    else if (operation === 'spotlight') action = shell('spotlight');
    else action = shell('open-target', { target: operation, ...(entityTargets.includes(operation) ? { id: takeId() } : {}) });
  } else if (command === 'menu') {
    action = shell(`menu-${operation}`, operation === 'open' ? { id: takeId() } : operation === 'choose' ? { ref: takeRef() } : {});
  } else {
    switch (operation) {
      case 'history-back': action = {kind:'history-window',op:'back'}; break;
      case 'state': case 'read': action = { kind: operation }; break;
      case 'click': action = { kind: 'click', ref: takeRef() }; break;
      case 'focus': action = shell(operation, { pane: take(value => panes.includes(value), `expected pane ${panes.join('|')}`) }); break;
      case 'search': action = shell(operation, { text: take(value => printable(value, 0, 256), 'expected one search TEXT (maximum 256 characters)') }); break;
      case 'choose': action = shell(operation, { ref: takeRef(), value: take(value => printable(value, 1, 128), 'expected a choice VALUE (maximum 128 characters)') }); break;
      case 'type': action = shell(operation, { ref: takeRef(), text: take(value => printable(value, 1, 4096), 'expected TEXT (maximum 4096 characters)') }); break;
      case 'press': {
        const key = take(value => keys.includes(value), 'expected a reviewed key name');
        if (words.shift() !== '--within') invalid('press requires --within REF');
        action = shell(operation, { ref: takeRef(), key });
        break;
      }
      case 'scroll': action = shell(operation, { ref: takeRef(), direction: take(value => directions.includes(value), `expected direction ${directions.join('|')}`) }); break;
      case 'hover': case 'context-open': case 'context-choose': action = shell(operation, { ref: takeRef() }); break;
      case 'drag': {
        const from = takeRef(), to = takeRef();
        if (from === to) invalid('drag requires distinct FROM and TO refs');
        action = shell(operation, { from, to });
        break;
      }
      case 'trail': {
        if (words.length && !words[0].startsWith('--')) {
          const index = Number(take(value => /^[0-4]$/.test(value), 'expected breadcrumb index 0..4'));
          action = shell('trail', { index });
        } else {
          action = shell('trail');
        }
        break;
      }
      default: action = shell(operation);
    }
  }
  let json = false;
  while (words.length) {
    const flag = words.shift();
    if (flag === '--json' && !json) json = true;
    else if (['--all','--fewer','--return','--resume'].includes(flag) && action.detail?.kind === 'autoresearch-dashboard') action.detail.kind = `autoresearch-${flag === '--return' ? 'fewer' : flag.slice(2)}`;
    else if (flag === '--system' && action.kind === 'open-file' && !action.system) action.system = true;
    else if (flag === '--section' && action.kind === 'open' && action.screen === 'settings') action = { kind: 'open-settings', section: take(settingsSection, 'expected a reviewed Settings section') };
    else if (flag === '--briefing' && action.kind === 'open' && action.screen === 'reports') action = {kind:'report-briefing'};
    else if (action.kind === 'open' && action.screen === 'reports' && ['--inspect','--unread','--clear-unread','--kind','--category','--title','--clear-category','--clear-title','--routine','--clear-routine','--more'].includes(flag)) {
      const op = flag === '--inspect' ? 'list' : flag.slice(2);
      action = {kind:'report-browse',op,...(['kind','category','title'].includes(op) ? {value:take(value => printable(value,1,256),'expected a Reports filter')} : op === 'routine' ? {id:take(value => printable(value,1,256),'expected an exact routine ID')} : {})};
      if (!isBrowseReportsAction(action)) invalid('invalid Reports filter');
    }
    else if (action.kind === 'open-report' && !Object.hasOwn(action,'part') && !Object.hasOwn(action,'navigation') && ['--inspect','--newer','--older','--close','--fold','--discuss'].includes(flag)) {
      const op = flag === '--inspect' ? 'reader' : flag.slice(2);
      action = {kind:'report-browse',op,id:action.id,...(op === 'fold' ? {fold:Number(take(value => /^[1-9]\d{0,3}$/.test(value),'expected an ordinal from reader inspection'))} : {})};
    }
    else if (flag === '--part' && action.kind === 'open-report' && !Object.hasOwn(action, 'part') && !Object.hasOwn(action, 'navigation')) action.part = take(isReportPart, 'expected full or short');
    else if (['--saved-run', '--back', '--delete', '--undo', '--saved-inspect'].includes(flag) && action.kind === 'open-report' && !Object.hasOwn(action, 'part') && !Object.hasOwn(action, 'navigation')) action.navigation = flag.slice(2);
    else if (['--saved-focus','--saved-toggle'].includes(flag) && action.kind==='open-report' && !Object.hasOwn(action,'part') && !Object.hasOwn(action,'navigation')) { action.navigation=flag.slice(2); action.ref=take(value => /^[0-9a-f-]{36}$/.test(value),'expected a saved-run inspection ref'); }
    else if (['--newest','--earlier','--skills','--schedules','--expand-all','--collapse-all'].includes(flag) && action.target === 'agent' && !Object.hasOwn(action,'detail') && /^(?:main:main|durable:[a-f0-9]{8}|job:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/.test(action.id)) action.detail = {kind:flag.slice(2),id:'transcript'};
    else if (['--files-open','--files-fold'].includes(flag) && action.target === 'agent' && !Object.hasOwn(action,'detail') && /^durable:[a-f0-9]{8}$/.test(action.id)) action.detail = {kind:flag.slice(2),id:take(value => /^[1-9]\d{0,8}$/.test(value),'expected exact completed turn number')};
    else if (['--step','--step-open','--step-fold','--saved-step','--saved-open','--entry-detail','--entry-more','--child'].includes(flag) && action.target === 'agent' && !Object.hasOwn(action,'detail') && /^(?:main:main|durable:[a-f0-9]{8}|job:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/.test(action.id)) action.detail = {kind:flag.slice(2),id:take(value => /^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,255}$/.test(value),'expected exact retained activity identity')};
    else if (flag === '--screen' && action.target === 'integration' && !Object.hasOwn(action, 'screen')) action.screen = takeId();
    else if (flag === '--within' && action.kind === 'read' && !Object.hasOwn(action, 'within')) action.within = takeRef();
    else invalid('unexpected or duplicate argument');
  }
  if (Buffer.byteLength(JSON.stringify({ v: 1, action })) > 4096) invalid('request is too large');
  return { action, json };
}

async function hostAddress(root) {
  let address;
  try { address = JSON.parse(await readFile(join(root, 'client', 'host.json'), 'utf8')); }
  catch (error) {
    if (error?.code === 'ENOENT') throw Error('Hobkin is not running in the selected home. Open Hobkin first.');
    throw Error('Invalid Hobkin host address file.');
  }
  if (!Number.isInteger(address?.port) || address.port < 1 || address.port > 65535 || typeof address.token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(address.token)) throw Error('Invalid Hobkin host address file.');
  return address;
}

/** Project only the expected receipt fields. Never put arbitrary server properties or error messages in shell output. */
function receipt(body, token, action) {
  const controlsRequired = action.kind === 'read';
  const invalid = () => { throw Error('Invalid UI receipt from Hobkin host.'); };
  const text = value => {
    if (typeof value !== 'string' || value.includes(token) || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) invalid();
    return value;
  };
  const id = value => { if (!semanticId.test(text(value))) invalid(); return value; };
  const ref = value => { if (!opaqueRef(text(value))) invalid(); return value; };
  const nullable = value => value === null ? null : id(value);
  const label = value => { if (!text(value).trim() || value.length > 128) invalid(); return value; };
  const boolean = value => { if (typeof value !== 'boolean') invalid(); return value; };
  const shape = (record, required, optional = []) => {
    if (!record || typeof record !== 'object' || Array.isArray(record) || !required.every(key => Object.hasOwn(record, key)) || !Object.keys(record).every(key => required.includes(key) || optional.includes(key))) invalid();
  };
  const fields = ['screen', 'revision', 'visible', 'focus', 'overlay', 'selection'];
  shape(body, ['ok', 'windowId', 'home', 'view']);
  const { view } = body;
  if (action.kind === 'tiers-window') {
    shape(view, fields, ['overlayStack']);
    if (body.ok !== true || view.screen !== 'tiers' || view.visible !== true || view.focus !== null || view.selection !== null || view.overlay !== 'dialog' || JSON.stringify(view.overlayStack) !== '["dialog"]' || !Number.isSafeInteger(view.revision) || view.revision < 0) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (action.kind === 'backup-window' || Object.hasOwn(view ?? {},'backupWindow')) {
    if (body.ok !== true || !matchesBackupWindow(action,view) || JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (action.kind === 'compute-remove' || Object.hasOwn(view ?? {},'computeRemove')) {
    if (body.ok !== true || !matchesComputeRemove(action,view) || JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (action.kind === 'agent-new-window' || Object.hasOwn(view ?? {},'agentNewWindow')) {
    if (body.ok !== true || !matchesAgentNewWindow(action,view) || JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (action.kind === 'mcp-window' || Object.hasOwn(view ?? {},'mcpWindow')) {
    if (body.ok !== true || !matchesMcpWindow(action,view) || JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (isPresentationAction(action) || Object.hasOwn(view ?? {},'presentation')) {
    if (body.ok !== true || !matchesPresentationView(action,view) || JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (action.kind === 'autoresearch-launch') {
    if (body.ok !== true || !matchesAutoresearchLaunch(action,view) || JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (action.kind==='open-proof' || Object.hasOwn(view??{},'proofWindow')) {
    if(body.ok!==true || !matchesProofWindow(action,view) || JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (action.kind === 'native-window' || action.kind === 'alerts' || action.kind === 'update-window' || Object.hasOwn(view ?? {},'nativeWindow') || Object.hasOwn(view ?? {},'alerts') || Object.hasOwn(view ?? {},'update')) {
    const matched = action.kind === 'native-window' ? matchesNativeWindow(action,view) : action.kind === 'alerts' ? isAlertWindowView(view) && matchesAlertWindowReceipt(action,view) : action.kind === 'update-window' ? isUpdateWindowView(view) && matchesUpdateWindowReceipt(action,view) : false;
    if(body.ok!==true||!matched||JSON.stringify(view).includes(token))invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (action.kind==='model-picker-window' || Object.hasOwn(view??{},'modelPicker')) {
    if(body.ok!==true||!matchesModelPickerView(action,view)||JSON.stringify(view).includes(token))invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (action.kind==='setup-controls-window' || Object.hasOwn(view??{},'setupControls')) {
    if(body.ok!==true||!matchesSetupControlsView(action,view)||JSON.stringify(view).includes(token))invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (action.kind==='setup-mac-window' || Object.hasOwn(view??{},'setupMac')) {
    if(body.ok!==true||!matchesSetupMacView(action,view)||JSON.stringify(view).includes(token))invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (action.kind==='setup-signin-window' || Object.hasOwn(view??{},'setupSignin')) {
    if(body.ok!==true||!matchesSetupSigninView(action,view)||JSON.stringify(view).includes(token))invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (action.kind==='setup-suggestions-window' || Object.hasOwn(view??{},'setupSuggestions')) {
    if(body.ok!==true||!matchesSetupSuggestionsView(action,view)||JSON.stringify(view).includes(token))invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (action.kind==='setup-project-window' || Object.hasOwn(view??{},'setupProject')) {
    if(body.ok!==true||!matchesSetupProjectView(action,view)||JSON.stringify(view).includes(token))invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (isActionWindowAction(action) || Object.hasOwn(view ?? {},'actionItems')) {
    if(body.ok!==true||!matchesActionWindow(action,view)||JSON.stringify(view).includes(token))invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if(action.kind==='voice-settings-focus'||Object.hasOwn(view??{},'voiceSettingsFocus')) {
    if(body.ok!==true||!matchesVoiceFocusView(action,view)||JSON.stringify(view).includes(token))invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (action.kind === 'voice-window' || Object.hasOwn(view ?? {},'voice')) {
    if(body.ok!==true||!matchesVoiceWindow(action,view)||JSON.stringify(view).includes(token))invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (action.kind === 'browser-chrome' || Object.hasOwn(view ?? {},'browserChrome')) {
    if (body.ok !== true || !matchesBrowserChromeView(action,view) || JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (action.kind === 'canvas-toolbar' || Object.hasOwn(view ?? {},'canvasToolbar')) {
    if(body.ok!==true||!matchesCanvasToolbar(action,view)||JSON.stringify(view).includes(token))invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (action.kind === 'home-guide' || Object.hasOwn(view ?? {}, 'homeGuide')) {
    if (action.kind !== 'home-guide' || !isHomeGuideView(view) || view.homeGuide.surface !== action.surface || JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (action.kind === 'home-choose' || Object.hasOwn(view ?? {}, 'homeChoice')) {
    if (action.kind !== 'home-choose' || !isHomeChoiceView(view) || view.homeChoice.ref !== action.ref || JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (action.kind === 'home-show' || Object.hasOwn(view ?? {}, 'home')) {
    if (action.kind !== 'home-show' || body.ok !== true || !isHomeWindowView(view) || JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (isFileWindowAction(action) || Object.hasOwn(view ?? {}, 'file') || Object.hasOwn(view ?? {}, 'link')) {
    if (body.ok !== true || !(matchesFileWindow(action,view) || matchesLinkWindow(action,view)) || JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (isQuestionWindowAction(action) || Object.hasOwn(view ?? {}, 'question')) {
    if (body.ok !== true || !isQuestionWindowView(view) || !matchesQuestionWindowReceipt(action,view.question) || JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (isChatWindowAction(action)) {
    if (body.ok !== true || !matchesChatWindow(action,view) || JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (isHistoryWindowAction(action)) {
    if (body.ok !== true || !matchesHistoryWindow(action, view) || JSON.stringify(view).includes(token)) invalid();
    return {ok:true, windowId:id(body.windowId), home:text(body.home), view};
  }
  if (isBriefingAction(action)) {
    if (body.ok !== true || !isBriefingView(view) || JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (isWorkflowTargetAction(action) || Object.hasOwn(view ?? {},'workflowTarget')) {
    const spotlight = action.kind === 'shell' && (action.op === 'menu-choose' || action.op === 'choose' && action.value === 'open');
    if (body.ok !== true || !(spotlight ? matchesSpotlightWorkflowReceipt(action.ref,view) : matchesWorkflowTarget(action,view)) || JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (isRoutineExactAction(action) || Object.hasOwn(view ?? {},'routineExact')) {
    if (body.ok !== true || !matchesRoutineExact(action,view) || JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (isRoutineOutcomeAction(action)) {
    if (body.ok !== true || !matchesRoutineOutcomeView(action,view) || JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (isRoutineWindowAction(action) || isRoutineDefinitionAction(action)) {
    if (body.ok !== true || !routineReceiptView(action,view) || JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (isBrowseReportsAction(action)) {
    if (body.ok !== true || !matchesBrowseReports(action,view) || JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (isUiDriveReportAction(action)) {
    if (body.ok !== true || !isUiDriveReportView(view) || !matchesReportReceipt(action, view.report) || JSON.stringify(view).includes(token)) invalid();
    return { ok: true, windowId: id(body.windowId), home: text(body.home), view };
  }
  if (isCollectionAction(action)) {
    if (body.ok !== true || !isCollectionView(view) || !matchesCollectionReceipt(action, view.collection) || JSON.stringify(view).includes(token)) invalid();
    return {ok: true, windowId: id(body.windowId), home: text(body.home), view};
  }
  if (action.kind === 'layout') {
    if (body.ok !== true) invalid();
    return {ok:true, windowId:id(body.windowId), home:text(body.home), view:projectLayoutWindowView(action, view, token)};
  }
  if (isUiDriveGoalWindowAction(action)) { if(body.ok!==true) invalid(); return {ok:true,windowId:id(body.windowId),home:text(body.home),view:goalWindowView(action,view,token)}; }
  if (isUiDriveProjectWindowAction(action)) {
    if (body.ok !== true) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view:projectWindowView(action,view,token)};
  }
  if (isSkillsDriveAction(action)) {
    if(body.ok!==true||!matchesSkillsDrive(action,view)||JSON.stringify(view).includes(token))invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (isExtensionsDriveAction(action)) {
    if(body.ok!==true||!matchesExtensionsDrive(action,view)||JSON.stringify(view).includes(token))invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (isMemoryDriveAction(action)) {
    if(body.ok!==true||!matchesMemoryDrive(action,view)||JSON.stringify(view).includes(token))invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (isMemoryNowDriveAction(action)) {
    if(body.ok!==true||!matchesMemoryNowDrive(action,view)||JSON.stringify(view).includes(token))invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (isReviewDetailAction(action)) {
    if(body.ok!==true||!matchesReviewDetail(action,view)||JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (isShortcutSheetAction(action)) {
    if(body.ok!==true||!matchesShortcutSheet(action,view)||JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (isReviewJourneyAction(action)||isReviewWorkspaceAction(action)) {
    if(body.ok!==true||!(isReviewJourneyAction(action)?matchesReviewJourney(action,view):matchesReviewWorkspace(action,view))||JSON.stringify(view).includes(token)) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  if (isYoloWindowAction(action)) {
    if(body.ok!==true) invalid();
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view:projectYoloWindowView(action,view,token)};
  }
  if (isUiDriveWorkAction(action)) {
    if (body.ok !== true) invalid();
    return {ok: true, windowId: id(body.windowId), home: text(body.home), view: projectWorkWindowView(action, view, token)};
  }
  if (isUiDriveSettingsAction(action)) {
    if (body.ok !== true) invalid();
    return {ok: true, windowId: id(body.windowId), home: text(body.home), view: projectSettingsWindowView(action, view, token)};
  }
  if (isUiDriveLudicrousAction(action)) {
    if (body.ok !== true) invalid();
    return {ok: true, windowId: id(body.windowId), home: text(body.home), view: projectLudicrousWindowView(action, view, token)};
  }
  const reviewed = action.kind === 'shell' && ['integration-controls','integration-choose'].includes(action.op);
  if (reviewed) {
    const choosing = action.op === 'integration-choose';
    shape(view, [...fields,'overlayStack','integrationControls',...(choosing ? ['integrationNavigation'] : [])]);
    if (body.ok !== true || view.screen !== 'integration-screen' || view.visible !== true || view.focus !== null || view.overlay !== null || view.selection !== null || !Array.isArray(view.overlayStack) || view.overlayStack.length || !Number.isSafeInteger(view.revision) || view.revision < 0) invalid();
    const c = view.integrationControls;
    shape(c,['id','screen','status','controls']);
    if (id(c.id) !== action.id || id(c.screen) !== action.screen || !['not-opted-in','not-observed','observed'].includes(c.status) || !Array.isArray(c.controls) || c.controls.length > 24 || (c.status !== 'observed' && c.controls.length) || (choosing && c.status !== 'observed')) invalid();
    const ids = new Set(), refs = new Set(), validRef = value => typeof value === 'string' && /^reviewed:[a-f0-9-]{36}$/.test(text(value));
    for (const row of c.controls) {
      shape(row,['id','label','role','state'],['ref']);
      if (!/^[a-z][a-z0-9-]{0,31}$/.test(id(row.id)) || ids.has(row.id) || text(row.label).length > 64 || !row.label.length) invalid();
      const safe = ['tab','drilldown','reveal','cancel'].includes(row.role);
      if (safe ? !['available','disabled','selected'].includes(row.state) : !['private-input','audio-permission','external-owner'].includes(row.role) || row.state !== 'human-only') invalid();
      if (!choosing && safe && row.state === 'available' ? !validRef(row.ref) || refs.has(row.ref) : Object.hasOwn(row,'ref')) invalid();
      ids.add(row.id); if (row.ref) refs.add(row.ref);
    }
    if (choosing) {
      shape(view.integrationNavigation,['ref','status']);
      if (!validRef(view.integrationNavigation.ref) || view.integrationNavigation.ref !== action.ref || view.integrationNavigation.status !== 'acknowledged') invalid();
    }
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view};
  }
  shape(view, fields, ['controls', 'surface', 'menu', 'menus', 'trail', 'effect', 'overlayStack', 'selectedTab', 'selectedEntity', 'focusedControl', 'controlStates', 'integrationRoute', 'integrationMenu', 'integrationCapabilities','agentDetail','autoresearch']);
  if (body.ok !== true || !Number.isSafeInteger(view.revision) || view.revision < 0) invalid();
  const agentDetail = action.kind === 'shell' && action.op === 'open-target' && action.target === 'agent' && action.detail;
  if (agentDetail) {
    const experiment = isAutoresearchDetail(agentDetail);
    if (experiment ? !matchesAutoresearchReceipt(action, view.autoresearch) || JSON.stringify(view.autoresearch).includes(token) : Object.hasOwn(view,'autoresearch')) invalid();
    const child = agentDetail.kind === 'child';
    if (!view.agentDetail || view.agentDetail.owner !== action.id || view.agentDetail.kind !== agentDetail.kind || view.agentDetail.id !== agentDetail.id || view.visible !== true || view.screen !== (action.id === 'main:main' ? 'mind' : 'agent') || view.focus !== null || view.selection !== null || (child ? view.overlay !== 'dialog' || view.overlayStack?.length !== 1 || view.overlayStack[0] !== 'popover' : view.overlay !== null || view.overlayStack?.length !== 0) || Object.keys(view).some(key => !['screen','revision','visible','focus','overlay','selection','overlayStack','agentDetail','autoresearch'].includes(key))) invalid();
    shape(view.agentDetail,['owner','kind','id']);
    return {ok:true,windowId:id(body.windowId),home:text(body.home),view:{...view,agentDetail:{owner:text(view.agentDetail.owner),kind:agentDetail.kind,id:text(view.agentDetail.id)}}};
  }
  if (Object.hasOwn(view,'agentDetail') || Object.hasOwn(view,'autoresearch')) invalid();
  const namedOpen = action.kind === 'shell' && action.op === 'open-target' && action.target === 'integration';
  const pin = action.kind === 'shell' && action.op === 'integration-menu';
  const inspect = action.kind === 'shell' && action.op === 'integration-capabilities';
  if ((Object.hasOwn(view, 'integrationRoute') && !namedOpen && !(action.kind==='shell'&&(action.op==='menu-choose'||action.op==='choose'&&action.value==='open'))) || (Object.hasOwn(view, 'integrationMenu') && !pin) || (Object.hasOwn(view, 'integrationCapabilities') && !inspect)) invalid();
  const ownerId = value => { if (!integrationId.test(id(value))) invalid(); return value; };
  let route;
  if (Object.hasOwn(view, 'integrationRoute')) {
    shape(view.integrationRoute, ['id', 'screen']);
    route = { id: ownerId(view.integrationRoute.id), screen: id(view.integrationRoute.screen) };
    if(view.screen!=='integration-screen'||view.selection!==`integration-screen:${route.screen}`||view.overlay||view.surface||view.overlayStack?.length)invalid();
  }
  const selection = route && view.selection === `integration-screen:${route.screen}` ? text(view.selection) : nullable(view.selection);
  const result = { ok: true, windowId: id(body.windowId), home: text(body.home), view: {
    screen: id(view.screen), revision: view.revision, visible: boolean(view.visible), focus: nullable(view.focus), overlay: nullable(view.overlay), selection, ...(route ? { integrationRoute: route } : {}),
  } };
  const enumId = (values, value) => {
    if (!values.includes(id(value))) invalid();
    return value;
  };
  if (Object.hasOwn(view, 'integrationMenu')) {
    const menu = view.integrationMenu;
    shape(menu, ['id', 'screen', 'visible']);
    result.view.integrationMenu = { id: ownerId(menu.id), screen: id(menu.screen), visible: boolean(menu.visible) };
  }
  if (Object.hasOwn(view, 'integrationCapabilities')) {
    const c = view.integrationCapabilities;
    shape(c, ['integration', 'screens', 'home', 'spotlight'], ['scope']);
    const spot = Object.hasOwn(c, 'scope');
    if (spot) {
      shape(view, [...fields, 'integrationCapabilities', 'overlayStack', 'surface']);
      if (c.scope !== 'spotlight' || view.screen !== 'spotlight' || view.overlay !== 'spotlight' || view.surface !== 'spotlight' || !Array.isArray(view.overlayStack) || view.overlayStack.length !== 1 || view.overlayStack[0] !== 'spotlight' || view.focus !== null || view.selection !== null || c.home !== null || !Array.isArray(c.screens) || c.screens.length || c.spotlight === null) invalid();
    } else {
      shape(view, [...fields, 'integrationCapabilities'], ['overlayStack']);
      if (view.overlay !== null || (view.overlayStack !== undefined && (!Array.isArray(view.overlayStack) || view.overlayStack.length)) || c.spotlight !== null || (c.home !== null && view.screen !== 'home')) invalid();
    }
    const bounded = (rows, max) => { if (!Array.isArray(rows) || rows.length > max) invalid(); return rows; };
    const unique = (seen, key) => { if (seen.has(key)) invalid(); seen.add(key); return key; };
    const tone = value => value === null ? null : enumId(['ok', 'warn', 'bad', 'quiet'], value);
    const ids = new Set();
    const screens = bounded(c.screens, 64).map(row => {
      shape(row, ['id', 'kind', 'pinned', 'rendered'], ['handoff', 'indicator']);
      const screen = { id: unique(ids, id(row.id)), kind: enumId(['bundled', 'reviewed'], row.kind), pinned: boolean(row.pinned), rendered: boolean(row.rendered) };
      if (screen.rendered && !screen.pinned) invalid();
      if (screen.kind === 'reviewed') screen.handoff = enumId(['human'], row.handoff);
      else if (Object.hasOwn(row, 'handoff')) invalid();
      if (Object.hasOwn(row, 'indicator')) {
        if (!screen.rendered) invalid();
        const i = row.indicator;
        if (i === null) screen.indicator = null;
        else {
          shape(i, ['icon', 'tone', 'badge', 'progress', 'rows', 'footerAsk']);
          screen.indicator = { icon: i.icon === null ? null : enumId(['target', 'compass', 'check', 'flame', 'puzzle'], i.icon), tone: tone(i.tone), badge: boolean(i.badge), progress: boolean(i.progress), footerAsk: boolean(i.footerAsk), rows: bounded(i.rows, 32).map(r => {
            shape(r, ['kind', 'tone']);
            return { kind: enumId(['read', 'ask'], r.kind), tone: tone(r.tone) };
          }) };
        }
      }
      return screen;
    });
    const contributions = (rows, kinds) => {
      if (rows === null) return null;
      const refs = new Set();
      return bounded(rows, 128).map(row => {
        shape(row, ['kind', 'ref']);
        if (!Number.isInteger(row.ref) || row.ref < 0 || row.ref >= 128) invalid();
        return { kind: enumId(kinds, row.kind), ref: unique(refs, row.ref) };
      });
    };
    result.view.integrationCapabilities = { ...(spot ? { scope: 'spotlight' } : {}), integration: ownerId(c.integration), screens, home: contributions(c.home, ['need', 'card', 'tile']), spotlight: contributions(c.spotlight, ['screen', 'setting', 'agent', 'project', 'report', 'routine', 'action', 'pull', 'issue', 'tip']) };
  }
  if (Object.hasOwn(view, 'overlayStack')) {
    if (!Array.isArray(view.overlayStack) || view.overlayStack.length > 16) invalid();
    result.view.overlayStack = view.overlayStack.map(kind => enumId(overlays, kind));
    if (view.surface === 'context-menu') {
      if (view.overlay !== 'menu' || view.overlayStack[0] !== 'menu' || !view.overlayStack.slice(1).every(layer => layer === 'submenu')) invalid();
    } else if (view.overlayStack.length && view.surface !== undefined && (view.overlayStack.length !== 1 || view.overlayStack[0] !== view.surface)) invalid();
  }
  if (Object.hasOwn(view, 'selectedTab')) result.view.selectedTab = enumId(observedTabs, view.selectedTab);
  if (Object.hasOwn(view, 'selectedEntity')) {
    shape(view.selectedEntity, ['kind', 'id']);
    result.view.selectedEntity = { kind: enumId(entityKinds, view.selectedEntity.kind), id: id(view.selectedEntity.id) };
  }
  if (Object.hasOwn(view, 'controlStates')) {
    if (!Array.isArray(view.controlStates) || view.controlStates.length > observedControls.length) invalid();
    const ids = new Set();
    result.view.controlStates = view.controlStates.map(state => {
      shape(state, ['id', 'enabled'], ['checked', 'expanded', 'selected']);
      const checked = { id: enumId(observedControls, state.id), enabled: boolean(state.enabled) };
      if (ids.has(checked.id)) invalid();
      ids.add(checked.id);
      if (Object.hasOwn(state, 'checked')) checked.checked = state.checked === 'mixed' ? text(state.checked) : boolean(state.checked);
      for (const field of ['expanded', 'selected']) if (Object.hasOwn(state, field)) checked[field] = boolean(state[field]);
      return checked;
    });
  }
  if (Object.hasOwn(view, 'focusedControl')) {
    result.view.focusedControl = enumId(observedControls, view.focusedControl);
    if (!result.view.controlStates?.some(state => state.id === view.focusedControl)) invalid();
  }
  const covered = Boolean(view.overlay || view.overlayStack?.length);
  if (view.visible && covered && (view.selectedTab !== undefined || view.selectedEntity !== undefined || view.focusedControl !== undefined || view.controlStates?.length || (view.overlayStack !== undefined && view.selection !== null) || view.menus || view.trail || (!view.surface && view.controls?.length))) invalid();
  if (Object.hasOwn(view, 'effect')) {
    if (!effects.includes(view.effect)) invalid();
    if (view.effect === 'text-select' && (!view.visible || view.screen !== 'reports' || view.overlay !== null || view.overlayStack?.length || view.surface !== undefined || view.selection === null)) invalid();
    result.view.effect = view.effect;
  }
  if (Object.hasOwn(view, 'surface')) {
    if (!['menu', 'spotlight', 'shortcuts', 'context-menu'].includes(view.surface) || (view.surface === 'context-menu' ? view.overlay !== 'menu' || view.overlayStack?.[0] !== 'menu' || !view.overlayStack.slice(1).every(layer => layer === 'submenu') : view.surface === 'menu' ? view.overlay !== null && view.overlay !== 'menu' : view.surface !== view.overlay) || !view.visible) invalid();
    result.view.surface = view.surface;
  }
  if (Object.hasOwn(view, 'menu')) {
    if (!['menu','context-menu'].includes(view.surface)) invalid();
    result.view.menu = view.surface === 'context-menu' ? enumId(['context'],view.menu) : enumId(menuIds, view.menu);
  }
  if (['menu','context-menu'].includes(view.surface) && !view.menu) invalid();
  if (Object.hasOwn(view, 'menus')) {
    if (view.overlay !== null || !Array.isArray(view.menus) || view.menus.length > 64) invalid();
    const ids = new Set();
    result.view.menus = view.menus.map(menu => {
      shape(menu, ['id', 'label']);
      const checked = { id: enumId(menuIds,menu.id), label: label(menu.label) };
      if (ids.has(checked.id)) invalid();
      ids.add(checked.id);
      return checked;
    });
  }
  if (Object.hasOwn(view, 'trail')) {
    if (!Array.isArray(view.trail) || view.trail.length > 6 || (view.overlay && !view.surface)) invalid();
    result.view.trail = view.trail.map(place => {
      shape(place, ['screen', 'selection']);
      return { screen: id(place.screen), selection: nullable(place.selection) };
    });
    const current = result.view.trail.at(-1);
    if (!current || current.screen !== view.screen || current.selection !== view.selection) invalid();
  }
  if (controlsRequired && !Object.hasOwn(view, 'controls')) invalid();
  if (Object.hasOwn(view, 'controls')) {
    if (!Array.isArray(view.controls) || view.controls.length > 128 || (view.controls.length && view.overlay && !view.surface)) invalid();
    const refs = new Set();
    let selected = false;
    result.view.controls = view.controls.map(control => {
      shape(control, ['ref', 'role', 'label', 'disabled'], ['gestures','workflowId','integrationTarget','selected']);
      const checked = { ref: ref(control.ref), role: id(control.role), label: label(control.label), disabled: boolean(control.disabled) };
      if (refs.has(checked.ref)) invalid();
      refs.add(checked.ref);
      if (Object.hasOwn(control,'selected')) {
        if (view.surface !== 'spotlight' || checked.role !== 'option') invalid();
        checked.selected = boolean(control.selected);
        if (checked.selected && selected) invalid();
        if (checked.selected) selected = true;
      }
      if (Object.hasOwn(control, 'gestures')) {
        if (!Array.isArray(control.gestures) || control.gestures.length > gestures.length || new Set(control.gestures).size !== control.gestures.length || !control.gestures.every(gesture => gestures.includes(gesture))) invalid();
        checked.gestures = [...control.gestures];
      }
      if (Object.hasOwn(control,'workflowId')) {
        if (view.surface !== 'spotlight' || view.overlay !== 'spotlight' || view.overlayStack?.length !== 1 || view.overlayStack[0] !== 'spotlight' || checked.role !== 'option' || checked.disabled || !checked.gestures?.includes('choose') || !isWorkflowTargetId(control.workflowId)) invalid();
        checked.workflowId = control.workflowId;
      }
      if(Object.hasOwn(control,'integrationTarget')){
        if(Object.hasOwn(control,'workflowId')||view.surface!=='spotlight'||view.overlay!=='spotlight'||view.overlayStack?.length!==1||view.overlayStack[0]!=='spotlight'||checked.role!=='option'||checked.disabled||!checked.gestures?.includes('choose'))invalid();
        shape(control.integrationTarget,['id','screen']);
        checked.integrationTarget={id:ownerId(control.integrationTarget.id),screen:id(control.integrationTarget.screen)};
      }
      return checked;
    });
  }
  if (covered) result.view.selection = null;
  if (!result.view.visible) result.view = { screen: result.view.screen, revision: result.view.revision, visible: false, focus: null, overlay: null, selection: null, ...(controlsRequired && Object.hasOwn(view, 'controls') ? { controls: [] } : {}) };
  return result;
}

function acknowledgeShell(action, view) {
  const invalid = () => { throw Error(`UI request did not acknowledge ${action.op}.`); };
  // The exact bound navigator receipt was checked above; it exposes no covered controls.
  if (action.op === 'open-target' && action.target === 'agent' && action.detail) {
    if (view.agentDetail?.owner !== action.id || view.agentDetail.kind !== action.detail.kind || view.agentDetail.id !== action.detail.id) invalid();
    return;
  }
  if (view.effect === 'text-select') {
    if (action.op !== 'choose' || action.value !== 'select' || !view.visible || view.screen !== 'reports' || view.overlay !== null || view.overlayStack?.length || view.surface || view.selection === null) invalid();
    return;
  }
  const expectedEffect = action.op === 'trail' && action.index !== undefined ? 'back' : effects.includes(action.op) ? action.op : undefined;
  if (!view.visible || ((view.overlay || view.overlayStack?.length) && !view.surface) || view.effect !== expectedEffect) invalid();
  if (view.overlayStack?.length && view.surface === 'menu' && action.op !== 'menu-open') invalid();
  switch (action.op) {
    case 'menu-list': if (!view.menus || view.overlay !== null) invalid(); break;
    case 'menu-open': if (view.surface !== 'menu' || view.menu !== action.id || !view.controls) invalid(); break;
    case 'menu-close': if (view.overlay !== null || view.surface === 'menu') invalid(); break;
    case 'spotlight': case 'search': case 'type':
      if (view.surface !== 'spotlight' || !view.controls) invalid(); break;
    case 'hover': if (!['spotlight','context-menu'].includes(view.surface) || !view.controls) invalid(); break;
    case 'focus': if (view.overlay || !({ chat: ['chat'], dock: ['agents'], canvas: ['canvas', 'screen'], agent: ['agent-chat'] })[action.pane].includes(view.focus)) invalid(); break;
    case 'trail': if (action.index !== undefined ? view.overlay !== null : (!view.trail?.length || view.overlay !== null)) invalid(); break;
    case 'integration-controls': case 'integration-choose': if (view.integrationControls?.id !== action.id || view.integrationControls.screen !== action.screen) invalid(); break;
    case 'integration-capabilities':
      if (!view.integrationCapabilities || view.integrationCapabilities.integration !== action.id || ['connect', 'unavailable'].includes(view.screen)) invalid(); break;
    case 'integration-menu': {
      const menu = view.integrationMenu;
      if (view.overlay || view.overlayStack?.length || view.surface || ['connect', 'unavailable'].includes(view.screen) || menu?.id !== action.id || menu.screen !== action.screen || menu.visible !== action.visible) invalid(); break;
    }
    case 'open-target': {
      if (action.target === 'integration') {
        const route = view.integrationRoute;
        if (view.overlay || view.overlayStack?.length || view.surface || view.screen !== 'integration-screen' || route?.id !== action.id || (action.screen !== undefined && route.screen !== action.screen) || view.selection !== `integration-screen:${route.screen}`) invalid();
        break;
      }
      if (action.target === 'agent' && /^(?:main|durable|job):/.test(action.id)) {
        const screen = action.id === 'main:main' ? 'mind' : 'agent';
        if (view.overlay || view.overlayStack?.length || view.surface || view.screen !== screen || view.selection !== action.id || view.selectedEntity?.kind !== 'agent' || view.selectedEntity.id !== action.id) invalid();
        break;
      }
      if (action.target === 'canvas') {
        if (!/^(?:main|durable:[0-9a-f]{8})$/.test(action.id) || view.overlay || view.overlayStack?.length || view.surface || view.focus !== (action.pane === 'conversation' ? action.id === 'main' ? 'chat' : 'agent-chat' : 'canvas') || view.screen !== (action.id === 'main' ? 'canvas' : 'agent') || view.selection !== action.id || view.selectedEntity?.kind !== 'canvas' || view.selectedEntity.id !== action.id) invalid();
        break;
      }
      const screen = ({ report: 'reports', routine: 'routines' }[action.target] ?? action.target);
      if (action.target === 'shortcuts' ? view.surface !== 'shortcuts' || !view.controls : view.overlay !== null || view.screen !== screen || (action.id !== undefined && view.selection !== action.id)) invalid();
      break;
    }
    case 'back': case 'leave': case 'menu-choose': if (view.overlay !== null) invalid(); break;
    case 'choose': if (view.overlay !== null || action.value !== 'open' && !(view.screen==='reports'&&!view.surface&&['select','expand','collapse'].includes(action.value)&&view.controlStates?.some(state=>state.enabled&&(action.value==='select'?state.id.startsWith('reports-show-')&&state.checked===true:state.id==='report-full'&&state.expanded===(action.value==='expand'))))) invalid(); break;
    case 'press': if (['Escape','Enter'].includes(action.key) ? view.overlay !== null : !(['ArrowUp','ArrowDown'].includes(action.key) && view.surface==='spotlight' && view.controls || ['PageUp','PageDown'].includes(action.key) && view.screen==='review' && !view.overlay && !view.surface&&view.controls)) invalid(); break;
    case 'scroll': if (!(view.surface === 'spotlight' || view.screen === 'review' && !view.overlay && !view.surface) || !view.controls || !['up', 'down'].includes(action.direction)) invalid(); break;
    case 'drag': if (view.screen !== 'agent' || view.overlay || view.surface || !view.controls) invalid(); break;
    case 'context-open': if (view.surface !== 'context-menu' || !view.controls) invalid(); break;
    case 'context-choose': if (!(view.surface === 'context-menu' && view.controls || !view.overlay && !view.surface)) invalid(); break;
    case 'context-close': if (!(view.surface === 'context-menu' && view.controls || !view.overlay && !view.surface)) invalid(); break;
    default: invalid(); // No generic success merely because the window returned a view.
  }
}

// A separate path also fails closed on hosts predating headless reads. Never retry through /ui/run.
async function readCatalog(root, { action, json }, fetchImpl) {
  const reviews = action.kind === 'review-journey';
  const unavailable = reviews
    ? 'Live review queue unavailable. Use --saved for local history only, not the current queue.'
    : 'Live Skills catalog unavailable. No window was opened.';
  let result;
  try {
    const home = await realpath(root);
    const dataRoot = resolveDataRoot(home);
    const { port, token } = await hostAddress(home);
    const response = await fetchImpl(`http://127.0.0.1:${port}/catalog/read`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`,
        'X-Hobkin-Home': encodeURIComponent(home), 'X-Hobkin-Data-Root': encodeURIComponent(dataRoot) },
      body: JSON.stringify({ v: 1, action }),
    });
    if (!response.body) throw Error();
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) throw Error();
      chunks.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body?.home !== home || body.source !== 'live-host' || JSON.stringify(body).includes(token)) throw Error();
    if (response.status === 404 && body.ok === false && body.error === 'not-found' && action.op === 'show') result = null;
    else {
      if (!response.ok || body.ok !== true || !matchesCatalogRead(action, body.view)) throw Error();
      result = { ok: true, home, source: 'live-host', view: body.view };
    }
  } catch { throw Error(unavailable); }
  if (!result) throw Error(reviews ? 'Review not found in the live queue.' : 'Skill not found in the live catalog.');
  return JSON.stringify(result, null, json ? 0 : 2) + '\n';
}

export async function runUiDrive(root, parsed, fetchImpl = fetch) {
  if (isCatalogRead(parsed.action)) return readCatalog(root, parsed, fetchImpl);
  try { return await runUiDriveRequest(root, parsed, fetchImpl); }
  catch(error) {
    const {action}=parsed;
    if(isReviewDetailAction(action)&&action.op==='proof-repeat')throw Error(`${error instanceof Error?error.message:'UI request unavailable.'} No repeat was dispatched by this command. To repeat explicitly, run hobkin proof again ${action.run}.`);
    throw error;
  }
}
async function runUiDriveRequest(root, { action, json }, fetchImpl) {
  const { port, token } = await hostAddress(root);
  let canonicalHome;
  try { canonicalHome = await realpath(root); }
  catch { throw Error('Could not resolve the selected Hobkin home.'); }
  const signal = AbortSignal.timeout(timeoutMs);
  let response;
  try {
    response = await fetchImpl(`http://127.0.0.1:${port}/ui/run`, {
      method: 'POST', redirect: 'manual', signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'X-Hobkin-Home': encodeURIComponent(canonicalHome) },
      body: JSON.stringify({ v: 1, action }),
    });
  } catch {
    if (signal.aborted) throw Error('UI request timed out; no retry was made.');
    throw Error(action.kind === 'native-window' ? 'Could not reach the running Hobkin host. Use the Hobkin Dock icon and Reload in the window error panel if displayed; no recovery was confirmed.' : 'Could not reach the running Hobkin host.');
  }
  if (response.status >= 300 && response.status < 400) throw Error('UI request refused a redirect.');
  if ([401, 403].includes(response.status)) throw Error('Hobkin host authentication failed.');
  let body;
  try { body = await response.json(); }
  catch {
    if (signal.aborted) throw Error('UI request timed out; no retry was made.');
    if (!response.ok) throw Error(`UI request failed (HTTP ${response.status}).`);
    throw Error('Invalid UI receipt from Hobkin host.');
  }
  if (action.kind==='shortcut-sheet' && action.op==='open' && body?.ok===false && body.error?.code==='unavailable') throw Error('Shortcut sheet unavailable. With the window clear and editing finished, use open settings --section keyboard, then open shortcuts. No shortcut sheet was confirmed.');
  if (action.kind === 'native-window' && body?.ok===false && body.error?.code==='unavailable' && action.op==='reload') throw Error('UI request failed (unavailable). A safe reload could not be established. Save drafts, finish editing or active voice capture, leave protected surfaces for Home, or use Reload in the displayed window error panel. No reload was confirmed.');
  if (action.kind === 'native-window' && body?.ok===false && body.error?.code==='unavailable' && action.op==='retry') throw Error('UI request failed (unavailable). Retry is offered only for the visible paused Internet check. No recovery was confirmed.');
  if (action.kind === 'native-window' && body?.ok===false && body.error?.code==='no-window') throw Error('UI request failed (no-window). Use the Hobkin Dock icon and Reload in the window error panel if displayed; no recovery was confirmed.');
  if (action.kind === 'autoresearch-launch' && body?.ok === false && body.error?.code === 'autoresearch-extension-unavailable') throw Error('Autoresearch cannot run: Pi does not have the extension available in this checkout. Inspect Settings / Extensions. Nothing started.');
  if (action.kind === 'autoresearch-launch' && body?.ok === false && body.error?.code === 'autoresearch-project-unavailable') throw Error('Autoresearch cannot run: the exact registered code checkout is not eligible or changed. Nothing started.');
  if (action.kind === 'autoresearch-launch' && body?.ok === false && body.error?.code === 'unavailable') throw Error('Autoresearch preparation unavailable. The exact native form, local Pi tier, registered code checkout and (for projects) pi-autoresearch extension are required. Nothing has started.');
  if (body?.ok === false && typeof body.error?.message === 'string' && failures.has(body.error.code)) throw Error(`UI request failed (${body.error.code}).${body.error.code === 'stale' ? ' Inspect the current window state again; no retry was made.' : body.error.code === 'unavailable' ? ' This destination or operation is not available in the current window.' : ''}`);
  if (!response.ok) throw Error(`UI request failed (HTTP ${response.status}).`);
  const result = receipt(body, token, action);
  if (result.home !== canonicalHome) throw Error('UI receipt belongs to a different home.');
  if (action.kind === 'open-settings' && result.view.settings?.status !== 'applied') throw Error('UI request did not acknowledge opening Settings.');
  if (action.kind === 'open' && result.view.screen !== action.screen) throw Error('UI request did not acknowledge the requested screen.');
  if (action.kind === 'open' && !result.view.visible) throw Error('UI requested screen is not visible.');
  if (action.kind !== 'shell' && result.view.effect !== undefined) throw Error('Invalid UI receipt from Hobkin host.');
  if (action.kind === 'open' && (result.view.overlay !== null || result.view.overlayStack?.length || result.view.surface)) throw Error('UI requested screen is covered by an overlay.');
  if (action.kind === 'click' && !result.view.file && !result.view.link) {
    if (!result.view.visible) throw Error('UI click destination is not visible.');
    if (result.view.overlay !== null || result.view.overlayStack?.length || result.view.surface) throw Error('UI click destination is covered by an overlay.');
    if (!screens.includes(result.view.screen)) throw Error('Invalid UI click destination.');
  }
  if (action.kind === 'shell' && !result.view.file && !result.view.link && !result.view.workflowTarget) acknowledgeShell(action, result.view);
  if (action.kind==='open-report' && ['saved-inspect','saved-focus','saved-toggle'].includes(action.navigation)) return `${JSON.stringify({ok:true,windowId:result.windowId,view:result.view},null,json?0:2)}\n`;
  if (json) return `${JSON.stringify(result)}\n`;
  if (action.kind==='close-settings'||action.kind==='sound-preview') return `${JSON.stringify(result.view.settings,null,2)}\n`;
  if (isPresentationAction(action)) return `${JSON.stringify(result.view.presentation,null,2)}\n`;
  if (action.kind === 'browser-chrome') return `${formatBrowserChrome(action, result.view.browserChrome)}\n`;
  const { view } = result;
  const lines = [`${view.screen} (${view.visible ? 'visible' : 'hidden'}, revision ${view.revision})`, `Window: ${result.windowId}  Home: ${result.home}`, `Focus: ${view.focus ?? 'none'}  Overlay: ${view.overlay ?? 'none'}  Selection: ${view.selection ?? 'none'}`];
  if(view.autoresearchLaunch) { const launch=view.autoresearchLaunch; lines.push(`${launch.project ? `Project ${launch.project}` : 'Home discussion (not an experiment)'} · This Mac · Pi ${launch.tier}`, `Folder: ${launch.cwd}`); }
  if(view.proofWindow) lines.push(JSON.stringify(view.proofWindow,null,2));
  if(view.voiceSettingsFocus) lines.push(`Human handoff: ${view.voiceSettingsFocus.field} focused. No setting saved or setup link opened.`);
  if(view.voice) lines.push(JSON.stringify(view.voice,null,2),...(view.voice.status==='human-handoff'?['Human handoff: use the focused native control yourself. Capture, reconnection or preset change was not dispatched.']:['cancel','interrupt'].includes(view.voice.op)?['Native interruption dispatched; completion is not verified.']:[]));
  if(view.nativeWindow) {
    lines.push(JSON.stringify(view.nativeWindow,null,2));
    if(view.nativeWindow.effect==='human-handoff') lines.push('Native handoff only: nothing was activated.');
    if(view.nativeWindow.effect==='reload-requested') lines.push('Reload requested; receipt was queued by the old window, not proof of delivery or recovery. Inspect status again after reconnection.');
    if(view.nativeWindow.effect==='retry-requested') lines.push('Internet check requested; no recovery or work restart was confirmed.');
  }
  if(view.alerts) {
    lines.push(JSON.stringify(view.alerts,null,2),'macOS permission is last observed; no permission prompt was requested.');
    if(view.alerts.navigation?.status==='human-handoff') lines.push('Human handoff only: no alert response was submitted.');
  }
  if(view.update) {
    lines.push(JSON.stringify(view.update,null,2));
    if(view.update.sourceState) lines.push('localState is the fresh, local-only checkout observation at localObservedAt. Version availability and cachedInTheWay are from previousObservedAt (origin checkedAt), not a fresh remote or dirty-state check.');
    if(view.update.result==='human-handoff') lines.push('Human handoff only; no provider check, update, or restart was performed.');
  }
  if(view.canvasToolbar) { lines.push(`Canvas: ${view.canvasToolbar.owner} revision ${view.canvasToolbar.revision}`, ...view.canvasToolbar.controls.map(row=>`${row.id}: ${row.state}`)); if(view.canvasToolbar.receipt) lines.push(`${view.canvasToolbar.receipt.control}: ${view.canvasToolbar.receipt.status}${view.canvasToolbar.receipt.status==='human-handoff'?' — use the visible button yourself; nothing opened.':''}`); }
  if (view.modelPicker) lines.push(JSON.stringify(view.modelPicker,null,2), 'Picker state only. Apply requires separate native confirmation.');
  if (view.setupControls) {
    const control=view.setupControls;
    lines.push(`Setup: ${control.step??'closed'}${control.line===null?'':` (line ${control.line})`}${control.question?` / ${control.question}`:''} — ${control.effect}.`,control.effect==='awaiting-human'?'Use the native setup control yourself. No skip, finish or work was dispatched.':control.effect==='answered'?'The story accepted the answer; durable saving was not verified.':'No private answers are displayed.');
  }
  if (view.setupMac) lines.push(JSON.stringify(view.setupMac,null,2),['focused','awaiting-human'].includes(view.setupMac.effect)?'Human handoff only; nothing was installed or launched.':'Recorded measurement only; no remedy ran.');
  if (view.setupSignin) lines.push(JSON.stringify(view.setupSignin,null,2),['connect','focus'].includes(view.setupSignin.op)?'Human sign-in handoff; no authentication was started.':view.setupSignin.op==='controls'?'Mounted sign-in controls; use the offer once to focus, never activate.':'Last host observation, not a fresh credential probe.');
  if (view.setupSuggestions) lines.push(JSON.stringify(view.setupSuggestions,null,2),view.setupSuggestions.status==='awaiting-human'?'Use the existing native control; nothing was started or submitted.':'Routine suggestions/draft only; no routine was started.');
  if (view.setupProject) lines.push(`Setup: ${view.setupProject.question} ${view.setupProject.op} — local only; no folder or projects saved and Work was not started.`);
  if (view.homeGuide) lines.push(JSON.stringify(view.homeGuide,null,2));
  if (view.homeChoice) lines.push(`Home: ${view.homeChoice.destination} (${view.homeChoice.id})${view.homeChoice.destination==='external:human' ? ' — confirm in Hobkin; nothing opened yet.' : ''}`);
  if (view.home) lines.push(JSON.stringify(view.home,null,2));
  if (view.link) lines.push(`Link: ${view.link.kind} (${view.link.status})${view.link.status === 'handoff' ? ' — confirm in Hobkin; nothing opened yet.' : ''}`);
  if (view.file) lines.push(`File: ${view.file.path} (${view.file.status})`);
  if (view.question) lines.push(JSON.stringify(view.question,null,2));
  if (view.chat) { lines.push(`Composer: ${view.chat.target}`, JSON.stringify(view.chat)); if (view.chat.experiment) lines.push('Native Start experiment control prepared. Review and click it in Hobkin; no experiment was started.'); else if (['memory-see-in-window','memory-undo-in-window'].includes(view.chat.handoff)) lines.push('Human handoff: exact native memory See/Undo control focused; use it in Hobkin. Nothing opened and no memory changed.'); else if (view.chat.noEffect) lines.push('Native handoff only: this command did not send, stop, or dequeue anything.'); }
  if (view.history) lines.push(`History: ${view.history.id ?? 'list'}`);
  if (view.reportBriefing) lines.push(JSON.stringify(view.reportBriefing,null,2));
  if (view.actionItems) {lines.push(JSON.stringify(view.actionItems,null,2));if(view.actionItems.handoff)lines.push('Human handoff: the exact native control is focused; no review, external link or decision was activated.');}
  if (view.workflowTarget) lines.push(JSON.stringify(view.workflowTarget,null,2),'Requires your click; no workflow ran or changed.');
  if (view.routineExact) lines.push(JSON.stringify(view.routineExact,null,2));
  if (view.routineOutcome) lines.push(JSON.stringify(view.routineOutcome,null,2));
  if (view.routineWindow) {
    lines.push(JSON.stringify(view.routineWindow,null,2));
    if (['enable','disable'].includes(view.routineWindow.op)) lines.push('Use the native switch yourself. With a handoff ID, routines outcome reads its exact result if the host can confirm it; routines inspect shows only current state.');
  }
  if (view.routineDefinition) { lines.push(JSON.stringify(view.routineDefinition,null,2)); if (view.routineDefinition.status==='human-handoff') lines.push('Requires your click; no definition was deleted.'); }
  if (view.reportBrowse) lines.push(JSON.stringify(view.reportBrowse,null,2));
  if (view.report) lines.push(view.report.part === 'pending-delete' ? `Report: ${view.report.id}  Pending deletion; undo by ${new Date(view.report.until).toISOString()}` : `Report: ${view.report.id}  Part: ${view.report.part}`);
  if (view.layout) lines.push(formatLayout(view.layout));
  if(view.projectWindow) lines.push(`Project: ${view.projectWindow.project ?? view.projectWindow.island ?? "world"}${view.projectWindow.section ? `  Section: ${view.projectWindow.section}` : ""}${view.projectWindow.worker ? `  Worker: ${view.projectWindow.worker}` : ""}`);
  if(view.projectWindow?.offers) lines.push(...view.projectWindow.offers.map(o=>`${o.ref}  ${o.row}  ${o.target}`));
  if(view.projectWindow?.handoff) lines.push(`Human handoff: ${view.projectWindow.handoff.row} — ${view.projectWindow.handoff.target}. Native control focused; nothing opened.`);
  if(view.skillsDrive) lines.push(JSON.stringify(view.skillsDrive,null,2));
  if(view.extensionsDrive) lines.push(JSON.stringify(view.extensionsDrive,null,2));
  if(view.memoryDrive) lines.push(JSON.stringify(view.memoryDrive,null,2));
  if(view.memoryNowDrive) lines.push(JSON.stringify(view.memoryNowDrive,null,2));
  if(view.reviewJourney) lines.push(JSON.stringify(view.reviewJourney,null,2));
  if(view.shortcutSheet) lines.push(view.shortcutSheet.text===null?'All Shortcuts closed; focus restored.':'All Shortcuts (native Settings dialog):\n'+view.shortcutSheet.text);
  if(view.reviewWorkspace) lines.push(JSON.stringify(view.reviewWorkspace,null,2));
  if(view.reviewDetail) {lines.push(JSON.stringify(view.reviewDetail,null,2));if(view.reviewDetail.action.op==='suggestion-focus')lines.push('Focused the native suggestion for you; no note was edited and no verdict was submitted.');if(view.reviewDetail.action.op==='proof-repeat')lines.push(`No check was dispatched by this command. To repeat explicitly, run ${view.reviewDetail.state.command}.`);}
  if(view.goalWindow) lines.push(`Project: ${view.goalWindow.project}  Goal: ${view.goalWindow.goal}${view.goalWindow.planner ? `  Planner: ${view.goalWindow.planner}` : ""}`);
  if(view.yolo?.inspect) {
    lines.push('YOLO trust (shown on the page):',...view.yolo.trust.map(r=>`  ${r.key}: ${r.value === null ? 'unavailable' : r.unit === 'share' ? Math.round(100*r.value)+'%' : r.value}`));
    lines.push('Visible controls:',...view.yolo.targets.map(r=>`  ${r.ref}  ${r.label} — ${r.target} (${r.effect === 'handoff' ? 'requires you' : 'open'})`));
  } else if(view.yolo?.follow) lines.push(`YOLO: ${view.yolo.target} — ${view.yolo.status==='opened'?'opened':'focused for you; not activated'}`);
  else if(view.yolo) lines.push(`YOLO: ${view.yolo.project??'all projects'}${view.yolo.rule?`  ${view.yolo.rule}: ${JSON.stringify(view.yolo.value)} (${view.yolo.source})`:view.yolo.readiness?`  readiness ${view.yolo.ready?'ready':'not ready'}; checked ${view.yolo.checkedAt??'never'}; ${view.yolo.parts.map(p=>`${p.name}: ${p.state}`).join(', ')} (not deployment)` : ''}`);
  if (view.work) lines.push(`Work tab: ${view.work.tab}${Object.hasOwn(view.work, 'project') ? `  Project: ${view.work.project ?? 'all'}` : ''}${view.work.section ? `  Section: ${view.work.section}` : ''}${view.work.item ? `  Item: ${view.work.item}` : ''}`);
  if (view.backupWindow) lines.push(`Backup ${view.backupWindow.name}: ${view.backupWindow.status}. No restore or restart requested.`);
  if (view.computeRemove) lines.push(`Compute machine ${view.computeRemove.name}: ${view.computeRemove.status}. No machine was removed.`);
  if (view.agentNewWindow) lines.push(`New agent form: ${view.agentNewWindow.status}. No agent was started.`);
  if (view.mcpWindow) lines.push(`MCP server ${view.mcpWindow.server}: ${view.mcpWindow.status}.`);
  if (view.settings?.kind === 'open-settings' && view.settings.section) lines.push(`Section: ${view.settings.section}`);
  if (view.settings?.kind === 'read-setting') lines.push(view.settings.status === 'applied' ? `Setting ${view.settings.key}: ${JSON.stringify(view.settings.value)}` : `Setting ${view.settings.key}: ${view.settings.status}`);
  if (view.overlayStack?.length) lines.push(`Overlay stack: ${view.overlayStack.join(' > ')}`);
  if (view.selectedTab) lines.push(`Selected tab: ${view.selectedTab}`);
  if (view.autoresearch) {
    const v = view.autoresearch;
    lines.push(`Autoresearch: ${v.id} — ${v.phase} (${v.nativeVisible ? 'native dashboard' : 'source projection'}; conversation ${v.conversationState}, turn ${v.turn})`, `Working directory: ${v.workDir}`, `Playbook: ${v.playbook === null ? 'unknown' : v.playbook ? 'recorded' : 'not recorded'}`, ...v.summary);
    if (v.problem) lines.push(v.problem);
    if (v.columns.length) lines.push(v.columns.join(' | '), ...(v.earlier ? [`… ${v.earlier} earlier runs`] : []), ...v.rows.map(row => row.join(' | ')));
    else lines.push('No recorded measurements in this view.');
    if (v.resume) lines.push('Resume control focused for the human. Nothing submitted; no progress confirmed.');
  }
  if (view.agentDetail) lines.push(`Agent ${view.agentDetail.kind}: ${view.agentDetail.owner} ${view.agentDetail.id}`);
  if (view.selectedEntity) lines.push(`Selected entity: ${view.selectedEntity.kind} ${view.selectedEntity.id}`);
  if (view.focusedControl) lines.push(`Focused control: ${view.focusedControl}`);
  for (const state of view.controlStates ?? []) {
    const words = [state.enabled ? 'enabled' : 'disabled'];
    if (state.checked !== undefined) words.push(state.checked === 'mixed' ? 'mixed' : state.checked ? 'checked' : 'unchecked');
    if (state.expanded !== undefined) words.push(state.expanded ? 'expanded' : 'collapsed');
    if (state.selected !== undefined) words.push(state.selected ? 'selected' : 'not selected');
    lines.push(`Control ${state.id}: ${words.join(', ')}`);
  }
  if (view.collection) lines.push(`Collection: ${view.collection.collection}  Project: ${view.collection.project ?? 'all'}  Order: ${view.collection.order}`);
  if (view.integrationRoute) lines.push(`Integration: ${view.integrationRoute.id}  Screen: ${view.integrationRoute.screen}`);
  if (view.integrationControls) {
    const c = view.integrationControls;
    lines.push(`Reviewed controls: ${c.id} ${c.screen} — ${c.status === 'not-opted-in' ? 'no reviewed control opt-in' : c.status === 'not-observed' ? 'declared, not currently observed' : 'currently reported by reviewed frame'}`);
    for (const row of c.controls) lines.push(`${row.ref ?? '—'}  ${row.label} (${row.role}; ${row.state})`);
    if (view.integrationNavigation) lines.push('Navigation acknowledged by the current reviewed frame (integration attestation, not independent proof of inner UI state). Read controls again before choosing.');
  }
  if (view.integrationMenu) lines.push(`Integration menu: ${view.integrationMenu.id} ${view.integrationMenu.screen} (${view.integrationMenu.visible ? 'shown' : 'hidden'})`);
  if (view.effect) lines.push(`Observed: ${view.effect}`);
  if (view.menu) lines.push(`Menu: ${view.menu}`);
  for (const menu of view.menus ?? []) lines.push(`Menu ${menu.id}  ${menu.label}`);
  for (const place of view.trail ?? []) lines.push(`Trail: ${place.screen}${place.selection ? ` (${place.selection})` : ''}`);
  for (const control of view.controls ?? []) lines.push(`${control.ref}  ${control.role}  ${control.label}${control.disabled ? ' (disabled)' : ''}${control.selected ? ' (selected)' : ''}${control.gestures?.length ? ` [${control.gestures.join(', ')}]` : ''}`);
  return `${lines.join('\n')}\n`;
}
