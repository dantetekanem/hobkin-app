/** How a skill is described in a list an agent reads on every request, on Pi and on Antigravity. 103-lean-start. */

export const oneLine = text => text.replace(/\s+/g, ' ').trim();

/** How long a description may be for all of them to fit: only the longest are cut, and only when they must be. */
export function longestThatFits(lengths, most) {
  let left = most;
  for (const [index, length] of lengths.toSorted((a, b) => a - b).entries()) {
    const share = Math.floor(left / (lengths.length - index));
    if (length > share) return share;
    left -= length;
  }
  return Infinity;
}

const cutTo = (text, most) => (text.length <= most ? text : `${text.slice(0, most).replace(/\s+\S*$/, '').replace(/[,;:(]$/, '')}…`);
const SAYS_WHEN = /^(?:(?:also|always|only) )?(?:use|load|invoke|read this|triggers?)\b|\bshould be used\b/i;

/** A long description's two parts that choose a skill: what it is, its first sentence, and when to use it. */
export function shortened(text, most) {
  if (text.length <= most) return text;
  const [what, ...rest] = text.match(/.+?(?:[.!?](?=\s+[^a-z]|$)|$)\s*/g).map(sentence => sentence.trim());
  const when = SAYS_WHEN.test(what) ? undefined : rest.find(sentence => SAYS_WHEN.test(sentence));
  if (!when) return cutTo(text, most);
  // The space between them, and the mark for what is left out there.
  const room = most - 2;
  const forWhen = cutTo(when, Math.max(Math.ceil(room / 2), room - what.length));
  const forWhat = cutTo(what, room - forWhen.length);
  return `${forWhat}${forWhat.endsWith('…') ? '' : ' …'} ${forWhen}`;
}
