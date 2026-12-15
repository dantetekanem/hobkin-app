// A project buys 4, 3, 2 or 1 starts with twelve units of service. Compare integers, never
// the size of a project's backlog or a rounded fraction. Projectless discovery uses its grade.
const stride = { P0: 3, P1: 4, P2: 6, P3: 12 };
const PRODUCT_TURNS = 3;
const models = row => row.kind === 'machines' || row.item?.key?.startsWith('machine:');
const project = row => row.slug ?? '';
const cost = row => stride[row.priority ?? row.grade];
const bounded = (n, max) => Number.isInteger(n) && n >= 0 && n <= max ? n : 0;

/**
 * Charge successive rows from each project in their existing order, then merge by service.
 * Only the FIRST start can be admitted on this tick. Its checkpoint is relative to that
 * project's old service, so the counters stay in 0..12 and an absent project banks no turns.
 */
function rotate(rows, saved, tie) {
  const service = new Map();
  const preview = new Map();
  const turns = rows.map(row => {
    const slug = project(row);
    if (!service.has(slug)) service.set(slug, bounded(saved?.[slug], 12));
    const at = preview.get(slug) ?? service.get(slug);
    preview.set(slug, at + cost(row));
    return { row, at };
  });
  turns.sort((a, b) => a.at - b.at || tie(a.row, b.row));
  const first = turns[0];
  if (first) {
    for (const [slug, at] of service) service.set(slug, at - first.at);
    service.set(project(first.row), cost(first.row));
  }
  return { rows: turns.map(turn => turn.row), after: Object.fromEntries(service) };
}

/**
 * Product work and background models take three turns to one, rotating projects independently
 * inside each. Neither leaves workers idle when the other has nothing ready. Reading a plan,
 * skipping a row or declining an admission spends nothing: only begin saves the first turn.
 */
export function weightedTurns(rows, saved, tie) {
  if (!rows.length) return [];
  const product = rotate(rows.filter(row => !models(row)), saved?.product, tie);
  const model = rotate(rows.filter(models), saved?.model, tie);
  const ordered = [];
  let phase = bounded(saved?.phase, PRODUCT_TURNS);
  let p = 0;
  let m = 0;
  while (p < product.rows.length || m < model.rows.length) {
    const contested = p < product.rows.length && m < model.rows.length;
    const modelling = p === product.rows.length || (contested && phase === PRODUCT_TURNS);
    const row = modelling ? model.rows[m++] : product.rows[p++];
    if (contested) phase = (phase + 1) % (PRODUCT_TURNS + 1);
    if (ordered.length === 0) {
      const productAfter = modelling ? saved?.product : product.after;
      const modelAfter = modelling ? model.after : saved?.model;
      ordered.push({ ...row, turnsAfterStart: { phase, product: productAfter, model: modelAfter } });
    } else ordered.push(row);
  }
  return ordered;
}
