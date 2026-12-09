import { loadConfig } from './config.mjs';
import { runIntegrationInventory } from './integration-inventory.mjs';

/** Observation only: saved preference and live catalog are independent facts, not tool grants. */
export async function runBrowserPreferenceStatus(root, { json = false } = {}) {
  let saved = 'unknown';
  try {
    const setting = loadConfig(root).nativeBrowser;
    if (setting === undefined) saved = false; // Old/fresh configuration defaults to off.
    else if (typeof setting?.enabled === 'boolean') saved = setting.enabled;
  } catch { /* Unreadable or invalid configuration is not evidence of opt-out. */ }
  let integrationState = 'unknown', currentMainGuidance = 'unknown';
  try {
    const { rows, browserGuidance } = await runIntegrationInventory(root, ['list', '--json'], { observeBrowserGuidance: true });
    currentMainGuidance = browserGuidance;
    integrationState = rows.find(row => row.id === 'browser')?.state ?? 'absent';
  } catch { /* No authenticated and validated catalog, no runtime evidence. */ }
  const integrationRunning = integrationState === 'unknown' ? 'unknown' : integrationState === 'running';
  const status = {
    saved, integrationState, integrationRunning, currentMainGuidance,
    currentTurnTools: 'not observed', currentTurnAdmission: 'not observed',
  };
  const meaning = 'This preference selects native Canvas browser guidance for new agent sessions when on, or Chrome and each agent’s default tooling when off. An already-open main chat may need to be reopened or restarted to update its guidance. Current main guidance is the observed session prompt selection, not a tool or grant. The preference and catalog do not establish current-turn tool admission or restrict generic shell access.';
  const handoff = 'Use hobkin open settings --section browser, then the user-operated “Use native Hobkin browser” switch. No settings were changed.';
  return { text: json ? `${JSON.stringify({ ...status, meaning, handoff })}\n` : `Saved agent native Canvas browser opt-in: ${saved === 'unknown' ? 'Unknown (configuration unreadable or invalid)' : saved ? 'On' : 'Off'}\nBrowser integration: ${integrationState === 'unknown' ? 'unknown (live catalog not observed)' : integrationState}\nCurrent main session browser guidance: ${currentMainGuidance}\nCurrent turn tools offered/admitted: not observed.\n${meaning}\n${handoff}\n` };
}
