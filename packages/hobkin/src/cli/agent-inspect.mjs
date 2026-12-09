const handle = /^(?:main:main|durable:[a-f0-9]{8}|job:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/;
const identity = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const cursor = /^[a-f0-9]{64}$/;
const invalid = () => { throw Error('Invalid agent inspection command. Use an exact KIND:ID.'); };
export const inspectOps = ['activity', 'children', 'schedule-list', 'schedule-runs', 'files'];
export function parseInspection(op, words) {
  const id = words.shift();
  if (!handle.test(id ?? '') || op === 'files' && !id.startsWith('durable:')) invalid();
  const action = { op, id };
  let json = false;
  while (words.length) {
    const flag = words.shift();
    if (flag === '--json' && !json) json = true;
    else if (['activity', 'files'].includes(op) && flag === '--turn' && !action.turn && id.startsWith('durable:')) {
      const value = words.shift(); if (!/^[1-9]\d{0,8}$/.test(value ?? '')) invalid(); action.turn = Number(value);
    } else if (op === 'activity' && flag === '--before' && !action.before) {
      const value = words.shift(); if (!cursor.test(value ?? '')) invalid(); action.before = value;
    } else invalid();
  }
  return { action, json };
}
const count = n => Number.isSafeInteger(n) && n >= 0;
const optional = (value, check) => value === undefined || check(value);
const bad = () => { throw Error('Invalid agent inspection receipt from Hobkin host.'); };
export async function runInspection(ctx, { op, id, turn, before }) {
  const query = `?id=${id}${turn ? `&turn=${turn}` : ''}${before ? `&before=${before}` : ''}`;
  const { status, ok, body } = await ctx.request(`/agents/${op}`, undefined, query);
  if (status === 410) throw Error('Agent inspection: stale identity.');
  if (status === 503) throw Error('Agent inspection unavailable or cursor no longer retained.');
  if (!ok || body?.ok !== true || body.home !== ctx.home || body.id !== id || body.action !== op || JSON.stringify(body).includes(ctx.token)) bad();
  const exact = value => typeof value === 'string' && identity.test(value);
  const time = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value);
  const runStatus = run => {
    if (!time(run?.at) || !['passed','failed','pending','timed-out','error'].includes(run.outcome) || !optional(run.exitCode, Number.isSafeInteger) || !optional(run.woke, x => typeof x === 'boolean')) bad();
    const { at, outcome, exitCode, woke } = run; return { at, outcome, exitCode, woke };
  };
  if (op === 'schedule-runs') {
    if (!Array.isArray(body.schedules) || body.schedules.length > 100) bad();
    const schedules = body.schedules.map(row => {
      if (!exact(row.id) || !optional(row.does, x => ['shell','wake'].includes(x)) || !Array.isArray(row.runs) || row.runs.length > 200) bad();
      const runs = row.runs.map(run => {
        if (!optional(run.startedAt, time)) bad();
        return { ...runStatus(run), startedAt: run.startedAt };
      });
      return { id: row.id, does: row.does, runs };
    });
    if (!['active', 'not-live-retained-history'].includes(body.ownerStatus) || body.ownerStatus === 'not-live-retained-history' && !schedules.length) bad();
    return { id, schedules, ownerStatus: body.ownerStatus };
  }
  if (op === 'schedule-list') {
    if (!Array.isArray(body.schedules) || body.schedules.length > 100) bad();
    const schedules = body.schedules.map(row => {
      if (!exact(row.id) || !['waiting','running','paused','done','cancelled','expired','failed'].includes(row.state) || !optional(row.does, x => ['shell','wake'].includes(x)) || ![row.runs, row.wakes, row.maxRuns, row.maxWakes].every(x => optional(x, count)) || !optional(row.every, x => Number.isFinite(x) && x > 0) || ![row.nextAt, row.until].every(x => optional(x, time))) bad();
      const { id, state, does, runs, wakes, every, maxRuns, maxWakes, nextAt, until } = row;
      return { id, state, does, runs, wakes, every, maxRuns, maxWakes, nextAt, until, last: row.last === undefined ? undefined : runStatus(row.last) };
    });
    if (!['active','not-live-retained-history'].includes(body.ownerStatus) || body.ownerStatus === 'not-live-retained-history' && !schedules.length) bad();
    return { id, schedules, ownerStatus: body.ownerStatus };
  }
  const durable = id.startsWith('durable:');
  if (durable ? !count(body.turn) || body.turn < 1 || !count(body.currentTurn) || body.currentTurn < body.turn || (turn ? turn !== body.turn : body.turn !== body.currentTurn) || body.run !== `hobkin:${id.slice(8)}:${body.turn}` : body.run !== (id === 'main:main' ? '#main' : id.slice(4)) || body.turn !== undefined || body.currentTurn !== undefined) bad();
  const binding = { id, run: body.run, ...(durable ? { turn: body.turn, currentTurn: body.currentTurn } : {}) };
  if (op === 'files') {
    const label = value => typeof value === 'string' && value.length <= 1024 && Boolean(value.trim()) && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
    let files = null;
    if (body.files !== null) {
      const { project, branch, action, entries } = body.files ?? {};
      if (!label(project) || !label(branch) || !['local','pr','update-pr','push'].includes(action) || !Array.isArray(entries) || entries.length > 256) bad();
      files = { project, branch, action, entries: entries.map(row => {
        if (!label(row.path) || ![null,'Added','Modified','Deleted','Renamed'].includes(row.status) || row.from !== null && !label(row.from) || row.lines !== null && row.lines !== 'binary' && !(count(row.lines?.added) && count(row.lines?.removed))) bad();
        const { path, status, from } = row;
        const lines = row.lines === null || row.lines === 'binary' ? row.lines : { added: row.lines.added, removed: row.lines.removed };
        return { path, status, from, lines };
      }) };
    }
    if (!Array.isArray(body.offers) || body.offers.length > 2 || body.turn !== body.currentTurn && body.offers.length) bad();
    const offers = body.offers.map(row => {
      if (typeof row.shipping !== 'boolean' || !(row.shipping ? ['Open a Pull Request','Update Pull Request','Commit and push'] : ['Yes, go ahead','No, let’s rethink']).includes(row.label)) bad();
      return { label: row.label, shipping: row.shipping };
    });
    return { ...binding, files, offers };
  }
  if (op === 'children') {
    if (!Array.isArray(body.children) || body.children.length > 200) bad();
    const children = body.children.map(row => {
      if (![row.id, row.parentId, row.rootId].every(x => optional(x, exact)) || !['queued','running','cancelling','unknown','completed','failed','cancelled','reported','stopped'].includes(row.state) || !optional(row.startedAt, count) || !optional(row.endedAt, count)) bad();
      const { id, parentId, rootId, state, startedAt, endedAt } = row; return { id, parentId, rootId, state, startedAt, endedAt };
    });
    if (!Array.isArray(body.teams) || body.teams.length > 200) bad();
    const teams = body.teams.map(row => {
      if (typeof row.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,255}$/.test(row.id) || !['queued','running','unknown','failed','done'].includes(row.state) || ![row.lifecycle,row.group].every(x => optional(x,exact)) || ![row.startedAt,row.endedAt,row.stepCount,row.messageCount].every(x => optional(x,count)) || typeof row.reportRecorded !== 'boolean' || typeof row.controllable !== 'boolean') bad();
      const {id,state,lifecycle,group,startedAt,endedAt,stepCount,messageCount,reportRecorded,controllable} = row; return {id,state,lifecycle,group,startedAt,endedAt,stepCount,messageCount,reportRecorded,controllable};
    });
    return { ...binding, children, teams };
  }
  if (body.scope !== 'retained-activity' || !Array.isArray(body.steps) || body.steps.length > 40 || !(body.before === null || typeof body.before === 'string' && cursor.test(body.before)) || typeof body.retainedMayBeClipped !== 'boolean' || typeof body.olderUnavailable !== 'boolean') bad();
  const steps = body.steps.map(row => {
    if (!exact(row.id) || !['assistant','notice','shell','change','list','read','fetch','search','other','report','codemode','experiment'].includes(row.kind) || !optional(row.parent, exact) || !optional(row.at, count) || !optional(row.state, x => ['running','completed','failed'].includes(x))) bad();
    const { id, kind, at, state, parent } = row; return { id, kind, at, state, parent };
  });
  if (new Set(steps.map(row => row.id)).size !== steps.length) bad();
  if (!['working','waiting','running','unknown','retained-turn'].includes(body.state)) bad();
  let context = null, pulse = null;
  if (body.context !== null) { const {engine,tokens,window,auto,compacting,windowRemembered} = body.context ?? {}; if (!['pi','claude','antigravity'].includes(engine) || ![tokens,window].every(n => n === null || count(n)) || ![true,false,null].includes(auto) || typeof compacting !== 'boolean' || typeof windowRemembered !== 'boolean') bad(); context={engine,tokens,window,auto,compacting,windowRemembered}; }
  if (body.pulse !== null) { const {startedAt,lastTokenAt,tokens,phase,direction}=body.pulse??{};if(![startedAt,lastTokenAt,tokens].every(count)||!['working','thinking'].includes(phase)||!['up','down'].includes(direction))bad();pulse={startedAt,lastTokenAt,tokens,phase,direction}; }
  return { ...binding, scope: body.scope, state:body.state, context, pulse, steps, before: body.before, retainedMayBeClipped: body.retainedMayBeClipped, olderUnavailable: body.olderUnavailable };
}
