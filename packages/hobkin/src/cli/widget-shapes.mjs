// What a Home widget may be, and what a command widget's output may draw (078-home-widgets). Plain code with no Node
// module, so the window reads the same board and checks as the `hobkin widgets` command and the host.

/** hobkin's own sections, each at most once, under its own name. They draw what hobkin keeps, live. */
export const OWN_KINDS = ['stage', 'today', 'needs', 'yolo', 'problems', 'week', 'projects'];
export const KINDS = [...OWN_KINDS, 'clock', 'computer', 'command'];
export const SIZES = ['full', 'half', 'third', 'sixth'];
export const VIEWS = ['stat', 'facts', 'list', 'meters', 'gauges', 'bars', 'text'];
export const TONES = ['ok', 'warn', 'bad', 'info', 'accent', 'quiet'];
export const FRESHNESS = ['partial', 'stale', 'unavailable'];

/** Home before the first edit. Today and the subscription gauges share a row. */
export const OWN_BOARD = Object.freeze([
  { id: 'stage', kind: 'stage', size: 'full' },
  { id: 'today', kind: 'today', size: 'half' },
  { id: 'plans', kind: 'command', size: 'half', title: 'Subscriptions', run: 'hobkin usage --widget', every: '5m' },
  { id: 'needs', kind: 'needs', size: 'half' },
  { id: 'yolo', kind: 'yolo', size: 'half' },
  { id: 'problems', kind: 'problems', size: 'half' },
  { id: 'week', kind: 'week', size: 'half' },
  { id: 'projects', kind: 'projects', size: 'full' },
].map(widget => Object.freeze(widget)));

/** A broken board or a simulated home should not start commands or read personal usage. */
export const SECTIONS_ONLY = Object.freeze(OWN_BOARD.filter(widget => widget.kind !== 'command')
  .map(widget => widget.kind === 'today' ? Object.freeze({ ...widget, size: 'full' }) : widget));

/** The size each of the user's kinds of widget takes when it names none. */
const SIZE_OF = { clock: 'third', computer: 'third', command: 'half' };
/** What each of the user's kinds of widget takes besides its id, kind and size. hobkin's own sections take nothing more. */
const FIELDS = { clock: ['title', 'zone'], computer: ['title'], command: ['title', 'run', 'every', 'cwd'] };

export const MOST_WIDGETS = 40;
export const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const TITLE_MAX = 60;
const RUN_MAX = 4000;
export const EVERY_DEFAULT = '15m';
const EVERY_LEAST_MS = 30_000;
const EVERY_MOST_MS = 86_400_000;
const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

const hasWords = value => typeof value === 'string' && value.trim().length > 0;
const isNumber = value => typeof value === 'number' && Number.isFinite(value);
/** What a widget can print: a number, or words. */
const printable = value => isNumber(value) || hasWords(value);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** How often a command widget runs, in milliseconds: "30s", "15m", "2h" or "1d", from 30 seconds to a day. */
export function everyMs(every) {
  const match = /^(\d{1,5})([smhd])$/.exec(typeof every === 'string' ? every.trim() : '');
  const ms = match ? Number(match[1]) * UNIT_MS[match[2]] : NaN;
  const allowed = ms >= EVERY_LEAST_MS && ms <= EVERY_MOST_MS;
  if (!allowed) throw Error('every is how often it runs, such as "30s", "15m", "2h" or "1d": from 30 seconds to a day.');
  return ms;
}

/** Whether a time zone is one this Mac knows, such as "Europe/Lisbon". */
const knownZones = new Map();
function knownZone(zone) {
  if (typeof zone !== 'string') return false;
  const cached = knownZones.get(zone);
  if (cached !== undefined) return cached;
  let valid;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    valid = true;
  } catch {
    valid = false;
  }
  if (knownZones.size >= 512) knownZones.clear();
  knownZones.set(zone, valid);
  return valid;
}

/** The command and the folder it runs in, as a short stamp: a widget's result belongs to the command that made it. */
export function commandKey(run, cwd) {
  let hash = 0x811c9dc5;
  for (const character of `${run}\u0000${cwd ?? ''}`) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** A command widget's own fields, checked onto `widget`, which already holds its title. */
function checkCommand(asked, widget) {
  if (!widget.title) throw Error('A command widget needs a title, such as "Weather".');
  if (!hasWords(asked.run) || asked.run.length > RUN_MAX) {
    throw Error(`run is the shell command whose output the widget shows, at most ${RUN_MAX} characters.`);
  }
  if (asked.run.includes('\0')) throw Error('run is text.');
  widget.run = asked.run;

  widget.every = asked.every === undefined ? EVERY_DEFAULT : String(asked.every).trim();
  everyMs(widget.every);

  if (asked.cwd === undefined) return;
  const folder = hasWords(asked.cwd) && (asked.cwd.startsWith('/') || asked.cwd.startsWith('~/'));
  if (!folder) throw Error('cwd is a folder in full, or starting with ~/.');
  widget.cwd = asked.cwd;
}

/**
 * A widget as asked, checked: its id, kind and size, and only the fields its kind takes. Throws what is wrong, in words
 * an agent can act on. A command widget gets its `every`.
 */
export function checkWidget(asked) {
  if (!plain(asked)) throw Error('A widget is a JSON object, such as {"id": "clock", "kind": "clock"}.');
  const { kind } = asked;
  if (!KINDS.includes(kind)) throw Error(`kind is one of ${KINDS.join(', ')}.`);
  const own = OWN_KINDS.includes(kind);

  const id = asked.id ?? (own ? kind : undefined);
  if (typeof id !== 'string' || !ID.test(id)) throw Error('id is up to 40 lowercase letters, digits and dashes, such as "weather-home".');
  if (own && id !== kind) throw Error(`hobkin's own ${kind} section has the id "${kind}".`);
  if (!own && OWN_KINDS.includes(id)) throw Error(`"${id}" is the id of hobkin's own ${id} section. Pick another.`);

  const size = asked.size ?? (own ? SECTIONS_ONLY.find(widget => widget.kind === kind).size : SIZE_OF[kind]);
  if (!SIZES.includes(size)) {
    const percent = typeof size === 'string' && /^(?:\d+(?:\.\d+)?|\.\d+)%$/.test(size) ? parseFloat(size) : NaN;
    if (!(percent > 0 && percent <= 100)) throw Error(`size is one of ${SIZES.join(', ')}, or a percentage greater than 0 and up to 100%, such as "37.5%".`);
  }

  const fields = ['id', 'kind', 'size', ...(own ? [] : FIELDS[kind])];
  const extra = Object.keys(asked).find(field => !fields.includes(field));
  if (extra && own) throw Error(`hobkin's own sections take only id, kind and size, not ${extra}.`);
  if (extra) throw Error(`A ${kind} widget takes ${fields.join(', ')}, not ${extra}.`);

  const widget = { id, kind, size };
  if (asked.title !== undefined) {
    if (!hasWords(asked.title) || asked.title.trim().length > TITLE_MAX) throw Error(`title is words of at most ${TITLE_MAX} characters.`);
    widget.title = asked.title.trim();
  }
  if (kind === 'clock' && asked.zone !== undefined) {
    if (!hasWords(asked.zone) || !knownZone(asked.zone.trim())) throw Error('zone is a time zone this Mac knows, such as "America/Edmonton" or "Europe/Lisbon".');
    widget.zone = asked.zone.trim();
  }
  if (kind === 'command') checkCommand(asked, widget);
  return widget;
}

/**
 * The board's widgets checked one by one, and what was wrong with the first one left out: a widget that is not right,
 * a second widget with an id already used, or one past the most a board holds.
 */
export function checkBoard(widgets) {
  if (!Array.isArray(widgets)) return { widgets: [...SECTIONS_ONLY], problem: 'The widgets file has no list of widgets.' };
  const kept = [];
  const seenIds = new Set();
  let problem = null;
  for (const [index, asked] of widgets.entries()) {
    try {
      const widget = checkWidget(asked);
      if (seenIds.has(widget.id)) throw Error(`the id "${widget.id}" is used twice.`);
      if (kept.length >= MOST_WIDGETS) throw Error(`a board holds at most ${MOST_WIDGETS} widgets.`);
      seenIds.add(widget.id);
      kept.push(widget);
    } catch (error) {
      const name = plain(asked) && typeof asked.id === 'string' ? `"${asked.id}"` : `number ${index + 1}`;
      problem ??= `Widget ${name} was left out: ${error.message}`;
    }
  }
  return { widgets: kept, problem };
}

// What a widget's output draws, at most: past these a list is cut and words are clipped, so no widget grows without end.
const MOST_ROWS = { facts: 12, list: 10, meters: 8, gauges: 8, bars: 24 };
const MOST_COLUMNS = 3;
const LENGTH = { value: 40, label: 80, detail: 160, title: 120, aside: 40, gauge: 20, note: 240, text: 2000 };

const cut = (words, most) => (words.length > most ? `${words.slice(0, most - 1).trimEnd()}…` : words);
const clip = (value, most) => cut(String(value).replace(/\s+/g, ' ').trim(), most);

/** Text keeps its lines, so a command's few lines of output read as it printed them. */
function lines(value, most) {
  const printed = String(value).replace(/\r\n?/g, '\n').split('\n');
  const tidy = printed.map(line => line.replace(/[ \t]+/g, ' ').trimEnd()).join('\n');
  return cut(tidy.replace(/\n{3,}/g, '\n\n').trim(), most);
}

/** An optional field, clipped, or nothing when it has nothing to print. */
const optional = (name, value, most) => (printable(value) ? { [name]: clip(value, most) } : {});

function toneOf(value, where) {
  if (value === undefined) return {};
  if (!TONES.includes(value)) throw Error(`${where} tone is one of ${TONES.join(', ')}.`);
  return { tone: value };
}

function freshnessOf(value) {
  if (value === undefined) return {};
  if (!FRESHNESS.includes(value)) throw Error(`freshness is one of ${FRESHNESS.join(', ')}.`);
  return { freshness: value };
}

function webAddress(value, where) {
  let url;
  try {
    url = new URL(value);
  } catch {
    url = null;
  }
  const web = url && (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password;
  if (!web) throw Error(`${where} url is an http or https address.`);
  return url.href;
}

/** One bar of a gauges row, or null for a column the row has nothing in. */
function gaugeOf(cell, where) {
  if (cell === null) return null;
  if (!plain(cell) || !isNumber(cell.value)) throw Error(`${where} is null or needs a value that is a number.`);
  const max = cell.max === undefined ? 100 : cell.max;
  if (!isNumber(max) || max <= 0) throw Error(`${where} max is a number above 0.`);
  return {
    value: cell.value,
    max,
    ...optional('text', cell.text, LENGTH.gauge),
    ...optional('note', cell.note, LENGTH.gauge),
    ...toneOf(cell.tone, where),
  };
}

/** The heads of a gauges view: what each column measures, and what the words after its bars are. */
function gaugeColumns(columns) {
  if (!Array.isArray(columns) || !columns.length || columns.length > MOST_COLUMNS) throw Error(`A gauges view needs columns, a list of 1 to ${MOST_COLUMNS}, such as [{"label": "5 hours", "text": "left", "note": "resets"}].`);
  return columns.map((column, index) => {
    const asked = printable(column) ? { label: column } : column;
    if (!plain(asked) || !printable(asked.label)) throw Error(`Column ${index + 1} needs a label.`);
    return { label: clip(asked.label, LENGTH.aside), ...optional('text', asked.text, LENGTH.gauge), ...optional('note', asked.note, LENGTH.gauge) };
  });
}

/** Each view's rows, checked and clipped. `where` names the row in what is wrong with it. */
const ROW = {
  facts: (row, where) => {
    if (!printable(row.label) || !printable(row.value)) throw Error(`${where} needs a label and a value.`);
    return {
      label: clip(row.label, LENGTH.label),
      value: clip(row.value, LENGTH.value),
      ...toneOf(row.tone, where),
    };
  },
  list: (row, where) => {
    if (!printable(row.title)) throw Error(`${where} needs a title.`);
    return {
      title: clip(row.title, LENGTH.title),
      ...optional('detail', row.detail, LENGTH.detail),
      ...optional('aside', row.aside, LENGTH.aside),
      ...(row.url !== undefined ? { url: webAddress(row.url, where) } : {}),
      ...toneOf(row.tone, where),
    };
  },
  meters: (row, where) => {
    if (!printable(row.label) || !isNumber(row.value)) throw Error(`${where} needs a label and a value that is a number.`);
    const max = row.max === undefined ? 100 : row.max;
    if (!isNumber(max) || max <= 0) throw Error(`${where} max is a number above 0.`);
    return {
      label: clip(row.label, LENGTH.label),
      value: row.value,
      max,
      ...optional('note', row.note, LENGTH.aside),
      ...toneOf(row.tone, where),
    };
  },
  gauges: (row, where, columns) => {
    if (!printable(row.label)) throw Error(`${where} needs a label.`);
    if (row.status !== undefined) {
      if (row.cells !== undefined) throw Error(`${where} takes either cells or status, not both.`);
      if (!printable(row.status)) throw Error(`${where} status is text.`);
      return {
        label: clip(row.label, LENGTH.aside),
        status: clip(row.status, LENGTH.label),
        ...toneOf(row.tone, where),
      };
    }
    if (!Array.isArray(row.cells) || row.cells.length !== columns) throw Error(`${where} needs cells, one for each of the ${columns} columns: a gauge, or null for none.`);
    return {
      label: clip(row.label, LENGTH.aside),
      cells: row.cells.map((cell, index) => gaugeOf(cell, `${where} cell ${index + 1}`)),
      ...optional('stale', row.stale, LENGTH.aside),
    };
  },
  bars: (row, where) => {
    if (!printable(row.label) || !isNumber(row.value) || row.value < 0) throw Error(`${where} needs a label and a value of 0 or more.`);
    return {
      label: clip(row.label, LENGTH.aside),
      value: row.value,
      ...optional('note', row.note, LENGTH.aside),
    };
  },
};

/** Validates and normalizes an already-parsed JSON value into a widget body. */
export function bodyFromValue(value) {
  if (printable(value)) return { view: 'stat', value: clip(value, LENGTH.value) };
  if (!plain(value)) throw Error(`The command printed JSON that is not a widget: print an object with a view, one of ${VIEWS.join(', ')}.`);
  if (!VIEWS.includes(value.view)) throw Error(`view is one of ${VIEWS.join(', ')}.`);
  const note = optional('note', value.note, LENGTH.note);
  const freshness = freshnessOf(value.freshness);

  if (value.view === 'stat') {
    if (!printable(value.value)) throw Error('A stat needs a value, such as {"view": "stat", "value": "21°", "label": "Sunny"}.');
    return {
      view: 'stat',
      value: clip(value.value, LENGTH.value),
      ...optional('label', value.label, LENGTH.label),
      ...optional('detail', value.detail, LENGTH.detail),
      ...toneOf(value.tone, 'The stat\'s'),
      ...freshness,
      ...note,
    };
  }
  if (value.view === 'text') {
    if (!printable(value.text)) throw Error('A text needs its text, such as {"view": "text", "text": "All quiet"}.');
    return { view: 'text', text: lines(value.text, LENGTH.text), ...freshness, ...note };
  }

  if (!Array.isArray(value.rows)) throw Error(`A ${value.view} view needs rows, a list.`);
  const columns = value.view === 'gauges' ? gaugeColumns(value.columns) : null;
  const most = MOST_ROWS[value.view];
  const rows = value.rows.slice(0, most).map((row, index) => {
    if (!plain(row)) throw Error(`Row ${index + 1} is not an object.`);
    return ROW[value.view](row, `Row ${index + 1}`, columns?.length);
  });
  // The rows cut here, and those the command says it left out itself, such as the rest of a long list.
  const cutHere = Math.max(0, value.rows.length - most);
  const leftOut = Number.isSafeInteger(value.more) && value.more > 0 ? value.more : 0;
  const more = cutHere + leftOut;
  return { view: value.view, ...(columns ? { columns } : {}), rows, ...(more ? { more } : {}), ...freshness, ...note };
}

/**
 * What a command printed, as its widget draws it. JSON with a `view` draws that view; a bare number or string is one
 * value; anything that is not JSON is text. Throws what is wrong with JSON that is not one of the views.
 */
export function bodyOf(output) {
  const printed = String(output ?? '').trim();
  if (!printed) throw Error('The command printed nothing.');
  let value;
  try {
    value = JSON.parse(printed);
  } catch {
    return { view: 'text', text: lines(printed, LENGTH.text) };
  }
  return bodyFromValue(value);
}
