import { declaration } from './catalog.mjs';
import { runBombadilProperty } from './bombadil.mjs';
import { runHegelProperty } from './hegel.mjs';
import { DEFAULT_ACTIONS, DIGEST, isIdentifier, isPlainObject, OID } from './sandbox.mjs';

const unavailable = reason => ({ state: 'unavailable', reason });
const interrupted = () => ({ state: 'interrupted', reason: 'Property check interrupted.' });

function executableRule(input) {
  if (!isPlainObject(input)) throw Error('Missing rule');
  // Discovery metadata is never interpreted by the runner. Use the same schema as approval.
  const { source, config, kind, symbol, digest, ...binding } = input;
  if (digest !== undefined && (typeof digest !== 'string' || !DIGEST.test(digest))) throw Error('Invalid digest');
  const rule = declaration(binding, 'property', true);
  if (rule.engine === 'hegel' && !rule.actions?.length) rule.actions = DEFAULT_ACTIONS;
  return { ...rule, digest };
}

function validReplay(rule, trace) {
  if (!Array.isArray(trace)) return false;
  if (rule.engine === 'bombadil') return trace.length === 1 && trace[0] === `trace-${rule.digest}`;
  return trace.length <= rule.steps && trace.every(step => isIdentifier(step) && rule.actions.includes(step));
}

/** No shell commands or arbitrary CLI options come from the project. A tool error is never a violation. */
export async function runProperty({ repo, head, rule: input, replay, browserConsent } = {}, options = {}) {
  if (options.signal?.aborted) return interrupted();
  if (typeof repo !== 'string' || !repo.trim() || typeof head !== 'string' || !OID.test(head)) {
    return unavailable('A local repository and full commit ID are required.');
  }
  let rule;
  try { rule = executableRule(input); }
  catch { return unavailable('Invalid rule or adapter declaration.'); }
  if (replay !== undefined && !validReplay(rule, replay)) return unavailable('Replay does not match this rule.');
  if (rule.engine === 'bombadil') {
    const consent = browserConsent ?? options.browserConsent;
    if (!rule.digest || consent?.granted !== true || consent.ruleId !== rule.id || consent.digest !== rule.digest) {
      return unavailable('Bombadil requires explicit browser consent for this rule and digest.');
    }
  }
  try {
    const execute = options.backend ?? (rule.engine === 'hegel' ? runHegelProperty : runBombadilProperty);
    const raw = await execute({ repo, head, rule, replay, options });
    if (options.signal?.aborted || raw?.state === 'interrupted') return interrupted();
    const cases = Number.isSafeInteger(raw?.cases) && raw.cases > 0 ? { cases: raw.cases } : {};
    if (raw?.state === 'passed' && cases.cases) return { state: 'passed', ...cases };
    if (raw?.state === 'violated' && validReplay(rule, raw.trace)) return { state: 'violated', trace: raw.trace, ...cases };
    if (raw?.state === 'unavailable') return unavailable(raw.reason ?? 'Property check unavailable.');
    return unavailable('The runner did not provide a valid verdict.');
  } catch {
    return options.signal?.aborted ? interrupted() : unavailable('Property check could not complete.');
  }
}
