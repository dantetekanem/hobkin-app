/**
 * What a build run's tool call is, read without running anything (097-build-pulse): the language of a file and the
 * version the project's own files name for it, whether a file is a spec, a model, a test or code, which skill covers a
 * language among those the run can load, and what a shell command ran: a test, a type check, a lint, a model check, a
 * commit, a push, a look at the running thing, or the outcome being recorded. Pure: the caller hands in what was read.
 */

const LANGUAGES = [
  ['tsx', /\.tsx$/],
  ['jsx', /\.jsx$/],
  ['typescript', /\.(?:ts|mts|cts)$/],
  ['javascript', /\.(?:js|mjs|cjs)$/],
  ['ruby', /\.(?:rb|rake|gemspec)$|(?:^|\/)(?:Gemfile|Rakefile)$/],
  ['rust', /\.rs$/],
  ['go', /\.go$/],
  ['python', /\.py$/],
  ['swift', /\.swift$/],
  ['tla', /\.tla$/],
  ['css', /\.(?:css|scss|sass|less)$/],
  ['html', /\.(?:html|erb|vue|svelte)$/],
  ['kotlin', /\.kts?$/],
  ['java', /\.java$/],
  ['elixir', /\.exs?$/],
  ['shell', /\.(?:sh|bash|zsh)$/],
  ['sql', /\.sql$/],
];

/** A file's language by its ending, or null for prose, data and pictures. */
export function languageOf(path) {
  const file = String(path ?? '');
  return LANGUAGES.find(([, ending]) => ending.test(file))?.[0] ?? null;
}

const SPEC = /^_specs\/[^/]+\/(?:spec|notes)\.md$/;
const MODEL = /^_specs\/tla\/.+\.(?:tla|cfg)$/;
const TEST = /(?:^|\/)(?:tests?|spec|specs|__tests__|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|[_-]test\.[cm]?[jt]sx?$|_test\.(?:rb|go|py|exs)$|_spec\.rb$|(?:^|\/)test_[^/]+\.py$|Tests?\.swift$/;
const VISIBLE = /\.(?:tsx|jsx|css|scss|sass|less|html|erb|vue|svelte|storyboard|xib)$/;

/** What a file is to a change: its `spec`, a `model`, a `test`, `code`, or `other` for prose and data. */
export function fileKind(path) {
  const file = String(path ?? '');
  if (MODEL.test(file)) return 'model';
  if (SPEC.test(file)) return 'spec';
  const language = languageOf(file);
  if (!language || language === 'tla') return 'other';
  return TEST.test(file) ? 'test' : 'code';
}

/** Whether a change to the file changes what a person sees. */
export const isVisible = path => VISIBLE.test(String(path ?? '')) && fileKind(path) === 'code';

const cleanVersion = value => (typeof value === 'string' ? value.trim().replace(/^[\^~=v\s]+/, '') : '');
const firstMatch = (text, pattern) => (typeof text === 'string' ? pattern.exec(text)?.[1]?.trim() ?? '' : '');

function fromPackage(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return {};
  }
  if (!data || typeof data !== 'object') return {};
  const needs = name => cleanVersion(data.devDependencies?.[name] ?? data.dependencies?.[name] ?? data.peerDependencies?.[name]);
  const manager = typeof data.packageManager === 'string' ? data.packageManager : '';
  return {
    typescript: needs('typescript'),
    react: needs('react'),
    bun: firstMatch(manager, /^bun@([\w.-]+)/) || cleanVersion(data.engines?.bun),
    node: cleanVersion(data.engines?.node),
  };
}

function fromToolVersions(text) {
  const tool = name => firstMatch(text, new RegExp(`^${name}\\s+([\\w.-]+)`, 'm'));
  return { ruby: tool('ruby'), node: tool('nodejs') || tool('node'), bun: tool('bun'), python: tool('python'), go: tool('golang') || tool('go'), rust: tool('rust') };
}

// Each file a project names a version in, and what it says. A file that names nothing gives nothing.
const VERSION_FILES = {
  'package.json': fromPackage,
  '.tool-versions': fromToolVersions,
  '.ruby-version': text => ({ ruby: cleanVersion(text).replace(/^ruby-/, '') }),
  'Gemfile.lock': text => ({ ruby: firstMatch(text, /^RUBY VERSION\s*\n\s*ruby (\d[\d.]*)/m), rails: firstMatch(text, /^ {4}rails \(([\d.]+)\)/m) }),
  'Cargo.toml': text => ({ rust: firstMatch(text, /^rust-version\s*=\s*"([^"]+)"/m), rustEdition: firstMatch(text, /^edition\s*=\s*"([^"]+)"/m) }),
  'rust-toolchain.toml': text => ({ rust: firstMatch(text, /^channel\s*=\s*"([^"]+)"/m) }),
  'go.mod': text => ({ go: firstMatch(text, /^go (\d[\d.]*)/m) }),
  'Package.swift': text => ({ swift: firstMatch(text, /^\/\/\s*swift-tools-version:\s*([\d.]+)/m) }),
  'pyproject.toml': text => ({ python: firstMatch(text, /^requires-python\s*=\s*"([^"]+)"/m) }),
  '.python-version': text => ({ python: cleanVersion(text) }),
  '.node-version': text => ({ node: cleanVersion(text) }),
  '.nvmrc': text => ({ node: cleanVersion(text) }),
  '.bun-version': text => ({ bun: cleanVersion(text) }),
};

/**
 * The versions the project's files name for a file's language and what runs it, the nearest folder's word first.
 * `read(path)` gives a file's text by its path from the project's root, or null. Nothing is guessed: a version no file
 * names is left out.
 */
export function versionsFor(path, read) {
  const versions = {};
  const folders = String(path ?? '').split('/').slice(0, -1);
  for (let depth = folders.length; depth >= 0; depth -= 1) {
    const folder = folders.slice(0, depth).join('/');
    for (const [name, parse] of Object.entries(VERSION_FILES)) {
      let text = null;
      try {
        text = read(folder ? `${folder}/${name}` : name);
      } catch {
        // A file that cannot be read names nothing.
      }
      if (typeof text !== 'string') continue;
      for (const [key, value] of Object.entries(parse(text))) if (value && !versions[key]) versions[key] = value;
    }
  }
  return versions;
}

const named = (name, version) => (version ? `${name} ${version}` : name);
const runtime = ({ bun, node }) => (bun ? ` on Bun ${bun}` : node ? ` on Node ${node}` : '');
const withReact = ({ react }) => (react ? ` with React ${react}` : ' with React');
const PLAIN = { tla: 'TLA+', css: 'CSS', html: 'HTML', kotlin: 'Kotlin', java: 'Java', elixir: 'Elixir', shell: 'Shell', sql: 'SQL' };

/** A language as a person says it, with the versions the project names: "TypeScript 7.0.2 on Bun 1.4.5". */
export function languageLabel(language, versions = {}) {
  switch (language) {
    case 'typescript': return `${named('TypeScript', versions.typescript)}${runtime(versions)}`;
    case 'tsx': return `${named('TypeScript', versions.typescript)}${withReact(versions)}${runtime(versions)}`;
    case 'jsx': return `JavaScript${withReact(versions)}${runtime(versions)}`;
    case 'javascript': return `JavaScript${runtime(versions)}`;
    case 'ruby': return `${named('Ruby', versions.ruby)}${versions.rails ? ` with Rails ${versions.rails}` : ''}`;
    case 'rust': return `${named('Rust', versions.rust)}${versions.rustEdition ? `, edition ${versions.rustEdition}` : ''}`;
    case 'go': return named('Go', versions.go);
    case 'swift': return named('Swift', versions.swift);
    case 'python': {
      const least = /^>=\s*([\d.]+)$/.exec(versions.python ?? '');
      return least ? `Python ${least[1]} or later` : named('Python', cleanVersion(versions.python));
    }
    default: return PLAIN[language] ?? String(language);
  }
}

// The words in a skill's name that say it covers a language, the closest first.
const SKILL_WORDS = {
  tsx: [/react/, /typescript/, /javascript/],
  jsx: [/react/, /javascript/, /typescript/],
  typescript: [/typescript/],
  javascript: [/javascript/, /typescript/],
  ruby: [/rails/, /ruby/],
  rust: [/rust/],
  go: [/(?:^|-)go(?:lang)?(?:-|$)/],
  python: [/python/],
  swift: [/swift/],
  tla: [/tla/],
  css: [/css/],
  html: [/html/],
  kotlin: [/kotlin/],
  java: [/(?:^|-)java(?:-|$)/],
  elixir: [/elixir/],
};

/** The skill that covers a language, among the names the run can load, or null. */
export function skillFor(language, skills) {
  const names = [...(skills ?? [])].sort();
  for (const word of SKILL_WORDS[language] ?? []) {
    const found = names.find(name => word.test(name));
    if (found) return found;
  }
  return null;
}

const SKILL_FILE = /(?:^|\/)([^/]+)\/SKILL\.md$/;

/** The skill a tool call read: by `load_skill`, or by reading its `SKILL.md`. Null for any other call. */
export function skillRead({ tool, input }) {
  if (tool === 'load_skill') {
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    return SKILL_FILE.exec(name)?.[1] ?? (name && !name.includes('/') ? name : null);
  }
  if (tool === 'read') return SKILL_FILE.exec(typeof input?.path === 'string' ? input.path : '')?.[1] ?? null;
  return null;
}

/** Each code file to the models that say they govern it, from the `\* models:` lines of the specs given. */
export function modelsIndex(specs) {
  const index = {};
  for (const { path, text } of specs) {
    const files = [...String(text).matchAll(/^\s*\\\*\s*models:(.*)$/gm)].flatMap(line => line[1].split(',')).map(file => file.trim()).filter(Boolean);
    for (const file of files) (index[file] ??= []).push(path);
  }
  return index;
}

/** A command's text with the bodies of its here-documents taken out. */
const withoutHeredocs = command => command.replace(/<<-?\s*(['"]?)([A-Za-z_]\w*)\1[^\n]*\n[\s\S]*?\n[ \t]*\2(?=\s|$)/g, ' ');

/**
 * A command line as its commands, each a list of words and whether its output is piped on. Quotes group a word and are
 * taken off; `&&`, `||`, `;`, `|` and a new line end a command. Good enough to tell what ran; it expands nothing.
 */
function commandsOf(text) {
  const commands = [];
  let words = [];
  let word = null;
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = (piped = false) => {
    endWord();
    if (words.length) commands.push({ words, piped });
    words = [];
  };
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (char === '\'' || char === '"') {
      const close = text.indexOf(char, at + 1);
      const end = close < 0 ? text.length : close;
      word = (word ?? '') + text.slice(at + 1, end);
      at = end;
    } else if (char === '\\' && at + 1 < text.length) {
      at += 1;
      if (text[at] !== '\n') word = (word ?? '') + text[at];
    } else if (char === '\n' || char === ';') endCommand();
    else if ((char === '&' || char === '|') && text[at + 1] === char) {
      endCommand();
      at += 1;
    } else if (char === '|') endCommand(true);
    else if (/\s/.test(char)) endWord();
    else word = (word ?? '') + char;
  }
  endCommand();
  return commands;
}

const ASSIGNMENT = /^[A-Za-z_]\w*=/;
const REDIRECT = /^\d*[<>]/;
const RUNNERS = new Set(['bun', 'npm', 'pnpm', 'yarn']);
const SHELLS = new Set(['bash', 'sh', 'zsh']);
const HOSTS = /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:\/|$)/;
// Flags that take a value, so the value is no file, and the ones that choose some tests out of the whole.
const VALUE_FLAGS = new Set(['--timeout', '--parallel', '--reporter', '--seed', '--jobs', '-j', '--concurrency', '--max-workers', '--config', '-c', '--bail', '--rerun-each', '--retry']);
const FILTER_FLAGS = new Set(['-t', '--test-name-pattern', '-k', '--grep', '-g', '-n', '--name', '--filter', '-p', '--package', '-e', '--exclude', '--only', '--tag', '--example']);

/** A command's words with what only wraps it taken off the front: variables, `env`, `time`, `npx`, `bundle exec`, `timeout 60`. */
function unwrapped(words) {
  let rest = words.filter(word => !REDIRECT.test(word));
  for (let again = true; again && rest.length;) {
    again = true;
    const [head, next] = rest;
    if (ASSIGNMENT.test(head) || ['env', 'time', 'nice', 'sudo', 'command', 'exec', 'npx', 'bunx', 'pnpx', 'xvfb-run'].includes(head)) rest = rest.slice(1);
    else if (head === 'timeout' && /^\d/.test(next ?? '')) rest = rest.slice(2);
    else if ((head === 'bundle' && next === 'exec') || (head === 'uv' && next === 'run') || (head === 'poetry' && next === 'run')) rest = rest.slice(2);
    else if (head === 'mise' && ['exec', 'x'].includes(next)) rest = rest.slice(rest.indexOf('--') >= 0 ? rest.indexOf('--') + 1 : 2);
    else again = false;
  }
  return rest;
}

const AT_A_LINE = /:\d+(?::\d+)?$/;

/**
 * A test command's own words: the files it names, whether it runs the whole suite, and whether it ran only some of what
 * it names (`filtered`): the tests a name picks, or the one at a line of a file.
 */
function testFact(args) {
  const files = [];
  let filtered = false;
  for (let at = 0; at < args.length; at += 1) {
    const word = args[at];
    const flag = word.split('=')[0];
    if (FILTER_FLAGS.has(flag)) {
      filtered = true;
      if (!word.includes('=')) at += 1;
    } else if (VALUE_FLAGS.has(flag)) {
      if (!word.includes('=') && /^\d|^[^-]/.test(args[at + 1] ?? '') && flag !== '--bail') at += 1;
    } else if (!word.startsWith('-') && !/^\d+$/.test(word) && word !== './...' && word !== '--') {
      if (AT_A_LINE.test(word)) filtered = true;
      files.push(word.replace(AT_A_LINE, ''));
    }
  }
  return { kind: 'test', whole: !filtered && files.length === 0, files, ...(filtered ? { filtered: true } : {}) };
}

const SCRIPT_KINDS = [
  ['test', /^test(?::|$)/],
  ['typecheck', /^(?:typecheck|type-check|check-types|types|tsc)(?::|$)/],
  ['lint', /^lint(?::|$)/],
  ['look', /^(?:dev|start|preview|serve)(?::|$)/],
];

/** hobkin's own commands in a run: the request gives them as its program, its script, the words, and `--home`. */
function hobkinFact(words, whole) {
  const isHobkin = words.some((word, at) => at < 3 && (/(?:^|\/)hobkin$/.test(word) || /(?:^|\/)main\.mjs$/.test(word)));
  if (!isHobkin) return null;
  const at = words.findIndex((word, index) => ['work', 'proof', 'canvas'].includes(word) && index < 4);
  if (at < 0) return null;
  const [area, action] = words.slice(at);
  if (area === 'proof' && action === 'check') {
    const spec = words.slice(at + 2).find(word => word.endsWith('.tla'));
    return spec ? { kind: 'model', spec } : null;
  }
  if (area === 'canvas' && action === 'show') return { kind: 'look' };
  if (area !== 'work') return null;
  if (action === 'try') return { kind: 'look' };
  if (action === 'evidence') return { kind: 'evidence' };
  if (action === 'item') return { kind: 'record', state: /"state"\s*:\s*"([a-z-]+)"/.exec(whole)?.[1] ?? null };
  if (action === 'guide') {
    const worked = /"worked"\s*:\s*(true|false)/.exec(whole)?.[1];
    return worked ? { kind: 'guide', worked: worked === 'true' } : null;
  }
  return null;
}

/** What one command of a line ran, or null for anything the pulse does not read. */
function factOf(words, whole) {
  const own = hobkinFact(words, whole);
  if (own) return own;
  const [head, ...args] = unwrapped(words);
  if (!head) return null;
  const tool = head.replace(/^(?:\.\/)?(?:bin|node_modules\/\.bin)\//, '');
  const [first, second] = args;

  if (RUNNERS.has(tool)) {
    if (tool === 'bun' && first === 'test') return testFact(args.slice(1));
    if (tool === 'npm' && first === 't') return testFact(args.slice(1));
    const script = first === 'run' || first === 'run-script' ? second : first;
    const kind = SCRIPT_KINDS.find(([, name]) => name.test(script ?? ''))?.[0];
    if (kind === 'test') return testFact(args.slice(first === 'run' || first === 'run-script' ? 2 : 1).filter(word => word !== '--'));
    if (kind) return kind === 'look' ? { kind } : { kind, whole: true };
    if (tool === 'bun' && first === 'x') return factOf(args.slice(1), whole);
    return null;
  }
  if (['vitest', 'jest', 'mocha', 'ava', 'pytest', 'rspec', 'phpunit', 'minitest'].includes(tool)) return testFact(tool === 'vitest' && first === 'run' ? args.slice(1) : args);
  if (['rails', 'rake'].includes(tool)) {
    if (first === 'test' || /^test:/.test(first ?? '')) return testFact(args.slice(1));
    return ['s', 'server'].includes(first) ? { kind: 'look' } : null;
  }
  if (tool === 'dev') return { kind: 'look' };
  if (['node', 'deno'].includes(tool) && (first === '--test' || first === 'test')) return testFact(args.slice(1));
  if (['python', 'python3'].includes(tool) && first === '-m' && ['pytest', 'unittest'].includes(second)) return testFact(args.slice(2));
  if (tool === 'cargo') {
    if (first === 'test') return testFact(args.slice(1));
    if (first === 'nextest' && second === 'run') return testFact(args.slice(2));
    if (first === 'check' || first === 'clippy') return { kind: 'typecheck', whole: true };
    if (first === 'fmt' && args.includes('--check')) return { kind: 'lint', whole: true };
    return first === 'run' ? { kind: 'look' } : null;
  }
  if (tool === 'go') {
    if (first === 'test') return testFact(args.slice(1));
    if (first === 'vet') return { kind: 'typecheck', whole: true };
    return first === 'run' ? { kind: 'look' } : null;
  }
  if (tool === 'swift') {
    if (first === 'test') return testFact(args.slice(1));
    if (first === 'build') return { kind: 'typecheck', whole: true };
    return first === 'run' ? { kind: 'look' } : null;
  }
  if (['mix', 'dotnet', 'make', 'gradle', 'gradlew'].includes(tool.replace(/^\.\//, '')) && first === 'test') return testFact(args.slice(1));
  if (tool === 'xcodebuild' && args.includes('test')) return { kind: 'test', whole: false, files: [] };
  if (['tsc', 'tsgo', 'mypy', 'pyright', 'sorbet'].includes(tool) || (tool === 'srb' && first === 'tc') || (tool === 'steep' && first === 'check')) return { kind: 'typecheck', whole: !args.some(word => ['-p', '--project'].includes(word)) };
  if (['eslint', 'rubocop', 'standardrb', 'golangci-lint', 'swiftlint', 'stylelint', 'oxlint'].includes(tool)) return { kind: 'lint', whole: args.every(word => word.startsWith('-')) };
  if (tool === 'biome' && ['check', 'lint', 'ci'].includes(first)) return { kind: 'lint', whole: true };
  if (tool === 'ruff' && first === 'check') return { kind: 'lint', whole: true };
  if (tool === 'prettier' && args.includes('--check')) return { kind: 'lint', whole: true };
  if (tool === 'git') {
    const verb = args.find((word, at) => !word.startsWith('-') && !['-C', '-c', '--git-dir', '--work-tree'].includes(args[at - 1]));
    if (verb === 'commit') return { kind: 'commit' };
    return verb === 'push' ? { kind: 'push' } : null;
  }
  if (tool === 'gh' && first === 'pr' && second === 'create') return { kind: 'push' };
  if (['curl', 'open', 'lightpanda', 'wget', 'http'].includes(tool) && args.some(word => HOSTS.test(word))) return { kind: 'look' };
  if (tool === 'screencapture' || tool === 'playwright' || (tool === 'xcrun' && first === 'simctl' && args.includes('screenshot'))) return { kind: 'look' };
  if (SHELLS.has(tool) && /^-\w*c$/.test(first ?? '') && second) return commandFacts(second)[0] ?? null;
  return null;
}

/**
 * What a shell command line ran, in order: each `{ kind }` with what that kind carries. A test names its `files`, says
 * whether it ran the `whole` suite or only some of what it names (`filtered`). A test, a type check and a lint each
 * name the folder they ran in when the line changed to one (`dir`), and say when their output is piped on (`piped`):
 * the line's exit code is then the last command's and not the check's. Words inside quotes, another word or a message
 * are not commands.
 */
export function commandFacts(command) {
  const whole = String(command ?? '');
  const facts = [];
  let dir = null;
  for (const { words, piped } of commandsOf(withoutHeredocs(whole))) {
    if (words[0] === 'cd' && words[1]) {
      dir = words[1].startsWith('/') || dir === null ? words[1] : `${dir}/${words[1]}`;
      continue;
    }
    const fact = factOf(words, whole);
    if (!fact) continue;
    const isCheck = ['test', 'typecheck', 'lint'].includes(fact.kind);
    facts.push({ ...fact, ...(isCheck && dir ? { dir } : {}), ...(isCheck && piped ? { piped: true } : {}) });
  }
  return facts;
}

const FAILED = /\b[1-9]\d* (?:fail(?:ed|ures?|ing)?|errors?)\b|\bFAIL(?:ED|URES?)?\b|\bnot ok\b|\(fail\)|\berror(?: TS\d+)?:/;
const PASSED = /\b\d+ pass(?:ed|ing)?\b|\b0 fail(?:ed|ures)?\b|\bPASS(?:ED)?\b|\btest result: ok\b|^ok\b|\b0 errors?\b|\bno (?:offenses|issues|errors)\b/m;

/**
 * How a check ended: `passed`, `failed`, or null when it cannot be told or never ran. An exit code other than 0 is a
 * failure, except the two that mean the command was not found or could not start. A check whose output was piped on is
 * read from what it printed, because the exit code is then another command's.
 */
export function checkOutcome({ exitCode, piped = false, output = '' }) {
  if (exitCode === 126 || exitCode === 127) return null;
  if (exitCode !== 0) return 'failed';
  if (!piped) return 'passed';
  if (FAILED.test(output)) return 'failed';
  return PASSED.test(output) ? 'passed' : null;
}
