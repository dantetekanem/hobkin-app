/**
 * What a shell command does, named from its text (the user, 2026-12-03: "we could allow terminal commands to be smarter,
 * so in here, could say 'running tests: {actual command}'"). A command row reads "Running tests: bun test
 * test/pool-placement.test.mjs" while it runs and "Ran tests: …" once done. It names tests, type checks, builds,
 * installs, lint and format, git, searches, reads and GitHub. A leading `cd … &&`, env and its options, and env
 * assignments are passed over to find the command, and the `cd` is left out of what follows the colon. A command it does
 * not know says only that it runs: "Running: ./deploy.sh". Pure, so its rules are tested without a window.
 */

/** What a command does while it runs and once done, and the command as it reads after the colon. */
export interface CommandName {
  running: string
  done: string
  /** The command as written, from its first word after any leading `cd … &&`. */
  rest: string
}

type Words = readonly [running: string, done: string]

const TEST: Words = ['Running tests', 'Ran tests']
const TYPES: Words = ['Checking types', 'Checked types']
const BUILD: Words = ['Building', 'Built']
const INSTALL: Words = ['Installing packages', 'Installed packages']
const LINT: Words = ['Linting', 'Linted']
const FORMAT: Words = ['Formatting', 'Formatted']
const SEARCH: Words = ['Searching', 'Searched']
const READ: Words = ['Reading', 'Read']

/** Each name in `names`, split at spaces, saying `words`. */
const named = (rows: readonly (readonly [Words, string])[]) => new Map(rows.flatMap(([words, names]) => names.split(' ').map((name) => [name, words] as const)))

/** Tools whose name says what they do, whatever follows it. */
const BY_NAME = named([
  [TEST, 'pytest vitest jest rspec'],
  [TYPES, 'tsc'],
  [LINT, 'eslint oxlint rubocop stylelint shellcheck golangci-lint'],
  [FORMAT, 'prettier gofmt black rustfmt'],
  [SEARCH, 'rg grep egrep fgrep find fd'],
  [READ, 'cat head tail wc'],
  [['Using GitHub', 'Used GitHub'], 'gh'],
])

const INSTALLS = named([[INSTALL, 'install']])

/** Tools that say what they do by the word after them: `cargo test`, `go vet`, `ruff format`. */
const BY_COMMAND = new Map<string, ReadonlyMap<string, Words>>([
  ['cargo', named([[TEST, 'test nextest'], [BUILD, 'build'], [LINT, 'clippy'], [FORMAT, 'fmt'], [INSTALL, 'add install']])],
  ['go', named([[TEST, 'test'], [BUILD, 'build'], [LINT, 'vet'], [FORMAT, 'fmt'], [INSTALL, 'get install']])],
  ['rails', named([[TEST, 'test']])],
  ['playwright', named([[TEST, 'test'], [INSTALL, 'install']])],
  ['vite', named([[BUILD, 'build']])],
  ['biome', named([[LINT, 'lint check'], [FORMAT, 'format']])],
  ['ruff', named([[LINT, 'check'], [FORMAT, 'format']])],
  ['uv', named([[INSTALL, 'sync add']])],
  ['poetry', named([[INSTALL, 'install add']])],
  ...['pip', 'pip3', 'bundle', 'gem', 'brew'].map((tool) => [tool, INSTALLS] as const),
])

/** A package script named for its work: `test`, `test:unit`, `typecheck`, `build:ui`, `lint:fix`, `format`. */
const SCRIPTS = named([[TEST, 'test e2e'], [TYPES, 'typecheck type-check check-types tsc'], [BUILD, 'build'], [LINT, 'lint'], [FORMAT, 'format fmt']])

const GIT = new Map<string, Words>([
  ['status', ['Checking status', 'Checked status']],
  ['diff', ['Reading the diff', 'Read the diff']],
  ['log', ['Reading history', 'Read history']],
  ['show', ['Reading a commit', 'Read a commit']],
  ['commit', ['Committing', 'Committed']],
  ['push', ['Pushing', 'Pushed']],
  ['pull', ['Pulling', 'Pulled']],
  ['fetch', ['Fetching', 'Fetched']],
  ['checkout', ['Checking out', 'Checked out']],
  ['grep', SEARCH],
])

const MANAGERS = new Set(['bun', 'npm', 'pnpm', 'yarn'])
/** A package manager's flags that take the word after them. */
const VALUE_FLAGS = new Set(['--cwd', '--filter', '-F', '--prefix', '-C', '--dir', '-w', '--workspace'])
/** Words that only start the command after them. */
const RUNNERS = ['time', 'npx', 'bunx', 'pnpx', 'bundle exec', 'uv run', 'poetry run', 'python -m', 'python3 -m'].map((runner) => runner.split(' '))
const ASSIGNMENT = /^[A-Za-z_]\w*=/
/** env's options that take the word after them. */
const ENV_VALUE_FLAGS = new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string'])
/** What a command this does not know says: that it runs, and then that it ran. */
const RUNS: Words = ['Running', 'Ran']
/** What lets a leading `cd` lead on to the command after it. */
const GOES_ON = new Set(['&&', ';', '\n'])

/** The words from the first that is not a flag, past the word a flag takes. */
function pastFlags(words: readonly string[]): readonly string[] {
  let index = 0
  while (index < words.length && words[index]!.startsWith('-')) index += VALUE_FLAGS.has(words[index]!) ? 2 : 1
  return words.slice(index)
}

/** The command's own words: without env assignments and what only starts it (`env`, `time`, `npx`, `bundle exec`, `timeout 60`). */
function ownWords(words: readonly string[]): readonly string[] {
  let own = words
  for (;;) {
    let index = 0
    if (own[0] === 'env') {
      // env's own options, some of which take the word after them (`-u NAME`), before what it runs.
      index = 1
      while (index < own.length && own[index]!.startsWith('-')) index += ENV_VALUE_FLAGS.has(own[index]!) ? 2 : 1
    }
    while (index < own.length && ASSIGNMENT.test(own[index]!)) index++
    const runner = RUNNERS.find((parts) => parts.every((part, at) => own[index + at] === part))
    if (runner) index += runner.length
    else if (own[index] === 'timeout' && /^\d/.test(own[index + 1] ?? '')) index += 2
    if (index === 0) return own
    own = pastFlags(own.slice(index))
  }
}

/** Output sent to a file (`>`, `>>`, `1>`) or a here-document (`<<`): a `cat` that writes. Errors sent away (`2>`) are not. */
const writes = (args: readonly string[]) => args.some((arg) => /^(1?>|<<)/.test(arg))

/** `sed -n` prints the lines asked for, and changes nothing unless it edits in place. */
function sedReads(args: readonly string[]): boolean {
  const flags = args.filter((arg) => /^-[A-Za-z]+$/.test(arg))
  return flags.some((flag) => flag.includes('n')) && !flags.some((flag) => flag.includes('i')) && !args.some((arg) => arg.startsWith('--in-place')) && !writes(args)
}

/** Git's command, past its own options before it (`-C <path>`, `-c <name>=<value>`, `--no-pager`). */
function gitWords(args: readonly string[]): Words | null {
  let index = 0
  while (index < args.length && args[index]!.startsWith('-')) index += args[index] === '-C' || args[index] === '-c' ? 2 : 1
  return GIT.get(args[index] ?? '') ?? null
}

const scriptWords = (name: string): Words | null => SCRIPTS.get(name.split(':')[0]!) ?? null

/** What a package manager does: install, its own test command, a script named for its work, or a tool it starts. */
function managerWords(manager: string, args: readonly string[]): Words | null {
  const [command, ...rest] = pastFlags(args)
  if (command === undefined) return manager === 'yarn' ? INSTALL : null
  if (['install', 'i', 'ci', 'add'].includes(command)) return INSTALL
  if (command === 'test' || command === 't') return TEST
  if (command === 'x' || command === 'exec' || command === 'dlx') return wordsOf(rest)
  if (command === 'run' || command === 'run-script') {
    const [script, ...after] = pastFlags(rest)
    return script === undefined ? null : (scriptWords(script) ?? toolWords(script, after))
  }
  // npm runs a script only through `run`. The others run one, or a tool, by its name: `pnpm lint`, `bun --bun tsc`.
  return manager === 'npm' ? null : (scriptWords(command) ?? toolWords(command, rest))
}

function toolWords(first: string, args: readonly string[]): Words | null {
  const tool = first.slice(first.lastIndexOf('/') + 1)
  if (MANAGERS.has(tool)) return managerWords(tool, args)
  if (tool === 'git') return gitWords(args)
  if (tool === 'node') return args.includes('--test') ? TEST : null
  if (tool === 'sed') return sedReads(args) ? READ : null
  const words = BY_NAME.get(tool)
  if (words) return words === READ && writes(args) ? null : words
  const command = args.find((arg) => !arg.startsWith('-'))
  return command === undefined ? null : (BY_COMMAND.get(tool)?.get(command.split(':')[0]!) ?? null)
}

function wordsOf(words: readonly string[]): Words | null {
  const own = ownWords(words)
  return own.length ? toolWords(own[0]!, own.slice(1)) : null
}

/** The shell operator at `index`: `&&`, `||`, `;`, `|`, `&` or a new line. An `&` in a redirection (`2>&1`, `&>`) is none. */
function operatorAt(text: string, index: number): string | null {
  const char = text[index]!
  if (char === ';' || char === '\n') return char
  if (char !== '&' && char !== '|') return null
  if (text[index + 1] === char) return char + char
  if (char === '&' && (text[index - 1] === '>' || text[index - 1] === '<' || text[index + 1] === '>')) return null
  return char
}

/**
 * The first command of the text, past any leading `cd` that leads on to it (`cd x && …`, `cd x; …`): its words, with
 * their quotes taken off, and where it starts. The text is read only as far as that command goes.
 */
function firstCommand(text: string): { words: string[]; start: number } | null {
  let words: string[] = []
  let word = ''
  let inWord = false
  let start = -1
  let quote = ''
  const begin = (at: number) => {
    if (start === -1) start = at
    inWord = true
  }
  const end = () => {
    if (inWord) words.push(word)
    word = ''
    inWord = false
  }
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!
    if (quote) {
      if (char === quote) quote = ''
      else word += char === '\\' && quote === '"' && index + 1 < text.length ? text[++index]! : char
    } else if (char === '\\') {
      // A backslash at the end of a line goes on to the next. Anywhere else it keeps the character after it as it is.
      index++
      if (text[index] === '\n') end()
      else {
        begin(index - 1)
        word += text[index] ?? ''
      }
    } else if (char === "'" || char === '"') {
      begin(index)
      quote = char
    } else if (char === ' ' || char === '\t') {
      end()
    } else {
      const operator = operatorAt(text, index)
      if (operator === null) {
        begin(index)
        word += char
        continue
      }
      end()
      index += operator.length - 1
      if (!words.length) continue
      if (words[0] !== 'cd' || !GOES_ON.has(operator)) return { words, start }
      words = []
      start = -1
    }
  }
  end()
  return words.length ? { words, start } : null
}

/**
 * What `text`, a shell command, does: its work where this knows it, else that it runs. Null only when nothing runs, as with
 * a lone `cd` or no words.
 */
export function nameCommand(text: string): CommandName | null {
  const command = firstCommand(text)
  // firstCommand passes over a cd that leads on to a command, so a cd it stops at is all there is.
  if (!command || command.words[0] === 'cd') return null
  const words = wordsOf(command.words) ?? RUNS
  return { running: words[0], done: words[1], rest: text.slice(command.start).trim() }
}

/** A command in one line: its first line, cut at 80 characters, with " …" where more was left out. */
export function shortCommand(text: string): string {
  const first = text.trimStart().split('\n', 1)[0] ?? ''
  return first.length > 80 || first !== text.trim() ? `${first.slice(0, 80)} …` : first
}
