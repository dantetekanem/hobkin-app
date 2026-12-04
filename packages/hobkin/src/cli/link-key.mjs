/*
 * Where a link card is kept, and under what name (the client's `_specs/089-link-cards`). `hobkin link` writes the card
 * and the window finds it again from the address a message pictures, so both name it the same way. This file runs in
 * Bun and in the window alike: no Node module in it.
 */

/** The folder in hobkin's home that holds the cards. */
export const LINKS_FOLDER = 'links';
/** A card's name: the SHA-256 of its address, in hex. Its words are `<name>.json`, its picture `<name>.<type>`. */
export const CARD_NAME = /^[0-9a-f]{64}$/;
export const PICTURE_FILE = /^[0-9a-f]{64}\.(?:png|jpg|gif|webp|avif)$/;

const MOST_ADDRESS_CHARS = 4096;

/**
 * An address as its card is kept: http or https only, with no name or password in it and no `#` part, its escapes
 * written one way, so `|` and `%7C` find the same card. Null for anything else.
 */
export function linkAddress(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > MOST_ADDRESS_CHARS) return null;
  let url;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || !url.hostname) return null;
  url.hash = '';
  try {
    return encodeURI(decodeURI(url.href));
  } catch {
    return url.href;
  }
}
