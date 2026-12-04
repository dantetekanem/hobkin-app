import { createHash, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { LINKS_FOLDER, linkAddress } from './link-key.mjs';

/*
 * `hobkin link <address>`: an agent shows the user a web page as a card, with its picture, title and price (the
 * client's `_specs/089-link-cards`). The agent asks for it, so the page is read here, in the agent's own turn, and
 * never by the window because a message named it. The card is kept in hobkin's home; the window draws it wherever a
 * message pictures the address, `![words](https://...)`, and reads only the kept card.
 */

const MOST_PAGE_BYTES = 1_500_000;
const MOST_PICTURE_BYTES = 5 * 1024 * 1024;
const WAIT_MS = 8000;
const MOST_HOPS = 4;
const MOST = { title: 160, site: 60, price: 40, note: 280 };
// The page sees a plain Safari, as it would from the user's own Mac: no name, no address of anyone's.
const AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15';
const USAGE = 'Usage: hobkin link <address> [--title words] [--price words] [--note words] [--image address or file]';
const OWN_WORDS = ['--title', '--price', '--note', '--image'];
const NEAR = 'is on this Mac or its network, so hobkin does not read it';

/** The name a card is kept under: the SHA-256 of its address, in hex. The window names it the same way. */
export const linkKeyOf = address => createHash('sha256').update(address, 'utf8').digest('hex');

// --- Addresses this Mac must not be sent to ---

function nearV4(address) {
  const [a, b, c] = address.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0 && c === 0)
    || (a === 198 && (b === 18 || b === 19));
}

/** Whether an address is this Mac, its network, or no real place: what a page could name to reach what only this Mac can. */
function nearAddress(address) {
  const kind = isIP(address);
  if (kind === 4) return nearV4(address);
  if (kind !== 6) return true;
  const ip = address.toLowerCase();
  const dotted = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return nearV4(dotted[1]);
  const mapped = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mapped) {
    const [high, low] = [parseInt(mapped[1], 16), parseInt(mapped[2], 16)];
    return nearV4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  return ip === '::' || ip === '::1' || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip) || ip.startsWith('ff') || ip.startsWith('64:ff9b:');
}

const resolveAll = host => lookup(host, { all: true, verbatim: true });

async function mustBeFar(url, resolve) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const found = isIP(host) ? [{ address: host }] : await resolve(host);
  if (!found.length || found.some(({ address }) => nearAddress(address))) throw Error(`${url.hostname} ${NEAR}.`);
}

// --- Reading, within limits ---

async function readUpTo(response, most) {
  const reader = response.body?.getReader();
  const parts = [];
  let size = 0;
  if (!reader) return { bytes: new Uint8Array(), whole: true };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.length;
    if (size > most) {
      await reader.cancel().catch(() => {});
      return { bytes: concat(parts).subarray(0, most), whole: false };
    }
  }
  return { bytes: concat(parts), whole: true };
}

function concat(parts) {
  const all = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

/** Reads an address, checking every hop before it is followed: a redirect is a place the page chose. */
async function fetchFar(address, { fetch, resolve, accept, most, wait }) {
  let url = new URL(address);
  for (let hop = 0; ; hop += 1) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw Error(`${url.protocol} is not a web address.`);
    await mustBeFar(url, resolve);

    const response = await fetch(url.href, {
      redirect: 'manual',
      signal: AbortSignal.timeout(wait),
      headers: { 'user-agent': AGENT, accept },
    });
    const redirected = response.status >= 300 && response.status < 400;
    const next = redirected ? response.headers.get('location') : null;
    if (next) {
      if (hop >= MOST_HOPS) throw Error('The page sends the reader on too many times.');
      url = new URL(next, url);
      continue;
    }
    if (!response.ok) throw Error(`The page answered ${response.status}.`);
    return { url, ...(await readUpTo(response, most)) };
  }
}

// --- What a page says about itself ---

// The named characters shops put in their tags most; any character also comes by its number.
const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  aacute: 'á', acirc: 'â', agrave: 'à', atilde: 'ã', ccedil: 'ç', eacute: 'é', ecirc: 'ê', iacute: 'í', oacute: 'ó', ocirc: 'ô', otilde: 'õ', uacute: 'ú',
  hellip: '…', ndash: '–', mdash: '—', reg: '®', trade: '™',
};

function decode(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name) => {
    if (name[0] !== '#') return NAMED[name.toLowerCase()] ?? whole;
    const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return Number.isInteger(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
  });
}

/** Words as a card shows them: one line, no control characters, cut at its most. */
function words(text, most, decoded = false) {
  if (typeof text !== 'string') return null;
  const line = (decoded ? text : decode(text)).replace(/[\p{Cc}\s]+/gu, ' ').trim();
  if (!line) return null;
  return line.length > most ? `${line.slice(0, most - 1).trimEnd()}…` : line;
}

function attributesOf(tag) {
  const found = {};
  for (const [, name, double, single, bare] of tag.matchAll(/([^\s="'<>/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    const key = name.toLowerCase();
    if (!(key in found)) found[key] = double ?? single ?? bare;
  }
  return found;
}

function textOf(value) {
  if (typeof value === 'number') return String(value);
  return typeof value === 'string' && value.trim() ? value : null;
}

/** A product's picture: an address, the first of several, or an image object's address. */
function pictureOf(value) {
  if (Array.isArray(value)) return pictureOf(value[0]);
  if (value && typeof value === 'object') return textOf(value.url ?? value.contentUrl);
  return textOf(value);
}

function offerOf(offers) {
  const offer = [offers ?? []].flat().find(item => item && typeof item === 'object');
  return offer ? { amount: textOf(offer.price ?? offer.lowPrice), currency: textOf(offer.priceCurrency) } : null;
}

function productIn(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 6) return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = productIn(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const types = [value['@type'] ?? []].flat();
  if (types.includes('Product') || types.includes('ProductGroup')) {
    const offer = offerOf(value.offers) ?? offerOf([value.hasVariant ?? []].flat()[0]?.offers);
    return { name: textOf(value.name), description: textOf(value.description), picture: pictureOf(value.image), amount: offer?.amount ?? null, currency: offer?.currency ?? null };
  }
  return productIn(value['@graph'], depth + 1);
}

function productOf(html) {
  for (const [, body] of html.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const found = productIn(JSON.parse(body.trim()));
      if (found) return found;
    } catch {
      // One broken block hides nothing else.
    }
  }
  return null;
}

/** A price as the page's own country writes it. A bare dollar sign could be several currencies, so it keeps its code. */
function priceOf(amount, currency, locale) {
  const value = Number(String(amount ?? '').trim());
  const code = String(currency ?? '').trim().toUpperCase();
  if (!amount || !Number.isFinite(value) || !/^[A-Z]{3}$/.test(code)) return null;
  let text = null;
  for (const place of [locale, 'en']) {
    try {
      text = new Intl.NumberFormat(place || 'en', { style: 'currency', currency: code }).format(value);
      break;
    } catch {
      // A tag the page made up: try plain English.
    }
  }
  if (!text) return null;
  const sign = text.replace(/[\d\s.,  -]/g, '');
  return sign.includes('$') && !/\p{L}/u.test(sign) ? `${text} ${code}` : text;
}

function absolute(address, page) {
  if (!address) return null;
  try {
    const url = new URL(decode(address.trim()), page);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** What a page says about itself, for a card: its Open Graph tags first, then the product it describes, then its title. */
export function readPage(html, pageUrl) {
  const tags = new Map();
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attributes = attributesOf(tag);
    const key = (attributes.property ?? attributes.name ?? attributes.itemprop ?? '').toLowerCase();
    if (key && typeof attributes.content === 'string' && attributes.content.trim() && !tags.has(key)) tags.set(key, attributes.content);
  }
  const tag = (...keys) => keys.map(key => tags.get(key)).find(Boolean) ?? null;
  const product = productOf(html);

  const pageTitle = html.match(/<title\b[^>]*>([^<]*)<\/title>/i)?.[1];
  const pageLanguage = html.match(/<html\b[^>]*\blang\s*=\s*["']?([a-z]{2,3}(?:[-_][a-z0-9]{2,8})*)/i)?.[1];
  const language = (tag('og:locale') ?? pageLanguage ?? '').replace('_', '-');
  const amount = tag('product:price:amount', 'og:price:amount', 'price') ?? product?.amount;
  const currency = tag('product:price:currency', 'og:price:currency', 'pricecurrency') ?? product?.currency;
  const picture = tag('og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src') ?? product?.picture;

  return {
    title: words(tag('og:title', 'twitter:title') ?? product?.name ?? pageTitle, MOST.title),
    site: words(tag('og:site_name', 'application-name'), MOST.site),
    note: words(tag('og:description', 'twitter:description', 'description') ?? product?.description, MOST.note),
    price: priceOf(amount, currency, language),
    picture: absolute(picture, pageUrl),
  };
}

// --- The picture ---

/** A picture's type by its first bytes, never by its name or what the server says. */
function pictureType(bytes) {
  const starts = (...head) => head.every((byte, at) => bytes[at] === byte);
  const text = (from, to) => String.fromCharCode(...bytes.subarray(from, to));
  if (starts(0x89, 0x50, 0x4e, 0x47)) return 'png';
  if (starts(0xff, 0xd8, 0xff)) return 'jpg';
  if (text(0, 4) === 'GIF8') return 'gif';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'webp';
  if (text(4, 8) === 'ftyp' && /^avi[fs]$/.test(text(8, 12))) return 'avif';
  return null;
}

async function pictureFrom(source, options) {
  if (source.startsWith('/') || source.startsWith('~/')) {
    const file = source.startsWith('~/') ? join(homedir(), source.slice(2)) : source;
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > MOST_PICTURE_BYTES) throw Error('The picture is not a file of 5 MB or less.');
    return readFileSync(file);
  }
  const { bytes, whole } = await fetchFar(source, { ...options, accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif', most: MOST_PICTURE_BYTES });
  if (!whole) throw Error('The picture is over 5 MB.');
  return bytes;
}

// --- Keeping the card ---

function keep(file, content) {
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, content, { mode: 0o600 });
    renameSync(temp, file);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // It may never have been written.
    }
    throw error;
  }
}

/** Keeps the card's picture as `<name>.<type>` and gives its file name. Throws, with a plain reason, when there is none to keep. */
async function keepPicture(folder, name, source, options) {
  const bytes = await pictureFrom(source, options);
  const type = pictureType(bytes);
  if (!type) throw Error('Its bytes are not a PNG, JPEG, GIF, WebP or AVIF picture.');

  const file = `${name}.${type}`;
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  keep(join(folder, file), bytes);
  return file;
}

/** Removes a picture an earlier card of this page kept under another type. */
function dropOtherPictures(folder, name, kept) {
  for (const file of readdirSync(folder)) {
    const earlierPicture = file.startsWith(`${name}.`) && file !== kept && !file.endsWith('.json') && !file.endsWith('.tmp');
    if (earlierPicture) unlinkSync(join(folder, file));
  }
}

const markdownWords = text => text.replace(/[\\[\]]/g, match => `\\${match}`);
const markdownAddress = href => (/[\s()<>]/.test(href) ? `<${href}>` : href);
const placeOf = url => url.hostname.replace(/^www\./, '');

/**
 * Reads the page, keeps its card and answers with the Markdown line that shows it. The agent's own words win over
 * the page's. A page that cannot be read still gives a card of the agent's words, and says why in `problems`.
 */
export async function saveLink(root, address, given = {}, { fetch = globalThis.fetch, resolve = resolveAll, now = Date.now(), wait = WAIT_MS } = {}) {
  const kept = linkAddress(address);
  if (!kept) throw Error('hobkin link takes an http or https address, with no name or password in it.');
  const href = new URL(address.trim()).href;
  const options = { fetch, resolve, wait };
  const problems = [];

  let page = { title: null, site: null, note: null, price: null, picture: null };
  try {
    const read = await fetchFar(href, { ...options, accept: 'text/html,application/xhtml+xml', most: MOST_PAGE_BYTES });
    page = readPage(new TextDecoder().decode(read.bytes), read.url);
  } catch (error) {
    problems.push(`The page was not read: ${error.message}`);
  }

  const name = linkKeyOf(kept);
  const folder = join(root, LINKS_FOLDER);
  const source = given.image ?? page.picture;
  let picture = null;
  if (source) {
    try {
      picture = await keepPicture(folder, name, source, options);
    } catch (error) {
      problems.push(`The picture was not kept: ${error.message}`);
    }
  }
  if (!picture) problems.push('The card has no picture: pass --image with the address of the product photo, or a picture file on this Mac.');

  const card = {
    title: words(given.title, MOST.title, true) ?? page.title,
    site: page.site ?? placeOf(new URL(href)),
    price: words(given.price, MOST.price, true) ?? page.price,
    note: words(given.note, MOST.note, true) ?? page.note,
  };
  const record = {
    version: 1,
    url: href,
    ...card,
    picture,
    savedAt: new Date(now).toISOString(),
  };
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  dropOtherPictures(folder, name, picture);
  keep(join(folder, `${name}.json`), `${JSON.stringify(record, null, 2)}\n`);

  return {
    markdown: `![${markdownWords(card.title ?? card.site)}](${markdownAddress(href)})`,
    card: { ...card, picture: Boolean(picture) },
    problems,
  };
}

/** `hobkin link <address> [--title words] [--price words] [--note words] [--image address or file]`. */
export async function runLinkCommand(root, args, dependencies = {}) {
  const rest = [...args];
  const given = {};
  let address = null;
  while (rest.length) {
    const word = rest.shift();
    if (OWN_WORDS.includes(word)) {
      if (!rest.length) throw Error(`${word} needs its words after it. ${USAGE}`);
      given[word.slice(2)] = rest.shift();
    } else if (word.startsWith('--')) throw Error(`Unknown option ${word}. ${USAGE}`);
    else if (address === null) address = word;
    else throw Error('hobkin link takes one address. Run it once for each page.');
  }
  if (!address) throw Error(USAGE);
  return saveLink(root, address, given, dependencies);
}
