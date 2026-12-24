const REFERENCE = /^About the routine “(.+?)” \((.+?)\):\n\n/

/** The line that begins a routine reply, so hobkin's chat can read the routine's file: the text sent is this and the user's words. */
export function withRoutineReference(routine: { title: string; file?: string }, words: string): string {
  return `About the routine “${routine.title}” (${routine.file}):\n\n${words}`
}

/** A message that begins with that line, shown as the words with "About <title>" above them. Other text is returned as it is. */
export function splitRoutineReference(text: string): { about?: string; text: string } {
  const match = REFERENCE.exec(text)
  return match ? { about: match[1], text: text.slice(match[0].length) } : { text }
}
