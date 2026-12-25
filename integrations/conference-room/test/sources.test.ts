import { afterEach, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { readSources, referenceLine } from '../sources.ts'
import { Library } from '../research.ts'
import { privateField, privatePath, privateTable, withhold } from '../sources/privacy.ts'
import { sshArguments } from '../sources/ssh.ts'

// Every host, person, posting and key below is made up. Nothing here opens a connection: `ssh` is a script in a
// temporary folder that runs the fixed remote program on this Mac, against a temporary SQLite file.
const agents = ['0a1b2c3d', '1b2c3d4e', '2c3d4e5f']
const homes: string[] = []
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }) })

type Json = Record<string, any>
const at = (ms: number) => new Date(Date.now() + ms).toISOString()
const minutes = 60_000

function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'evidence-')))
  homes.push(home)
  const root = join(home, 'data')
  const project = join(home, 'project')
  const folder = join(root, 'integrations', 'conference-room')
  const file = join(folder, 'source.json')
  const path = join(home, 'app data', 'app.sqlite')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  mkdirSync(join(project, 'src'), { recursive: true })
  mkdirSync(join(home, 'app data'))
  writeFileSync(join(project, 'README.md'), '# Practical experience\n\nShips tools people use.\n')
  writeFileSync(join(project, 'src', 'resume.ts'), 'export const years = 12\n')
  const grant: Json = {
    version: 1, project, agents, issued: at(-minutes), expires: at(30 * minutes), files: ['README.md', 'src/resume.ts'],
    database: {
      ssh: 'evidence-host', path,
      records: { table: 'jobs', id: 'id', columns: ['id', 'content', 'notes', 'review', 'updated'] },
      reference: [{ table: 'profile', columns: ['id', 'content'], single: true }, { table: 'urls', columns: ['alias', 'job'] }],
    },
  }
  const write = (value: unknown = grant, mode = 0o600) => {
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
    chmodSync(file, mode)
  }
  /** Notes what ssh was given, then does what the far side would: runs the last argument through a shell. */
  const ssh = (script = 'exec /bin/sh -c "$command"') => {
    const program = join(home, 'ssh')
    writeFileSync(program, `#!/bin/sh\necho called >> '${home}/calls'\nprintf '%s\\0' "$@" > '${home}/args'\nenv > '${home}/env'\nfor command; do :; done\n${script}\n`)
    chmodSync(program, 0o755)
    return program
  }
  const read = (given: { project?: string; ids?: string[]; signal?: AbortSignal; script?: string } = {}) =>
    readSources(root, given.project ?? project, given.ids ?? agents, given.signal ?? new AbortController().signal, ssh(given.script))
  return { home, root, project, folder, file, path, grant, write, read, calls: () => existsSync(join(home, 'calls')) ? readFileSync(join(home, 'calls'), 'utf8').trim().split('\n').length : 0 }
}
type Fixture = ReturnType<typeof fixture>

/** Runs, and gives back only the words of the refusal. */
async function refusal(run: Promise<unknown>) {
  const error = await run.then(value => { throw Error('Expected a refusal, not ' + JSON.stringify(value)?.slice(0, 200)) }, (error: unknown) => error)
  expect(error).toBeInstanceOf(Error)
  return (error as Error).message
}

function database(path: string, rows: [unknown, unknown, unknown, unknown, unknown][] = [[1, '{"title":"Editor"}', null, null, '2026-12-01']]) {
  const db = new Database(path, { create: true, strict: true })
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE jobs (id INTEGER PRIMARY KEY, content TEXT, notes TEXT, review TEXT, updated TEXT, internal TEXT DEFAULT 'column nobody granted');
    CREATE TABLE profile (id INTEGER PRIMARY KEY, content TEXT);
    CREATE TABLE urls (alias TEXT PRIMARY KEY, job INTEGER);
    CREATE TABLE private_notes (body TEXT);
    INSERT INTO private_notes VALUES ('table nobody granted');
    INSERT INTO profile VALUES (1, '{"summary":"Builds quiet software"}');
    INSERT INTO urls VALUES ('editor', 1);`)
  const insert = db.query('INSERT INTO jobs (id, content, notes, review, updated) VALUES (?, ?, ?, ?, ?)')
  db.transaction(() => { for (const row of rows) insert.run(...row as [number, string, string, string, string]) })()
  return db
}

test('an owner may pin exactly one completed turn per seat, never a partial set or raw chat text', async () => {
  const f = fixture()
  const pins = agents.map(id => ({ id, turn:1, sha256:'a'.repeat(64) }))
  for (const prepared of [pins.slice(1),[pins[0],pins[0],pins[1]],[...pins.slice(1),{...pins[0],id:'af13421b'}],
    pins.map(x => ({...x,turn:0})), pins.map(x => ({...x,text:'Unapproved'}))]) {
    f.write({...f.grant,prepared})
    expect(await refusal(f.read())).toMatch(/grant/i)
  }
  expect(f.calls()).toBe(0)
  database(f.path).close()
  f.write({...f.grant,prepared:pins})
  const evidence = (await f.read())!
  expect(evidence.prepared).toEqual(pins)
  writeFileSync(join(f.project, 'README.md'), 'Changed after admission')
  writeFileSync(join(f.project, 'never-granted.txt'), 'Not a permitted reference')
  const book = Library.snapshot(evidence.references!)
  const signal = new AbortController().signal
  expect(await book.read(['README.md','table:profile'], 'line 1', signal)).toMatch(/Practical experience[\s\S]*Builds quiet software/)
  await expect(book.read(['never-granted.txt'], 'line 1', signal)).rejects.toThrow()
  expect(f.calls()).toBe(1)
})

test('without a grant for this very room nothing is opened and nothing is contacted', async () => {
  const f = fixture()
  expect(await f.read()).toBeUndefined()
  f.write()
  expect(await f.read({ ids: [...agents, '3d4e5f60'] })).toBeUndefined()
  expect(await f.read({ ids: [agents[0], agents[1], '3d4e5f60'] })).toBeUndefined()
  expect(await f.read({ ids: [agents[0], agents[0], agents[1], agents[2]] })).toBeUndefined()
  expect(await f.read({ ids: agents.slice(0, 2) })).toBeUndefined()
  const other = join(f.home, 'other')
  mkdirSync(other)
  expect(await f.read({ project: other })).toBeUndefined()
  // A grant for another project is none of this room's business, even once it is stale or broken.
  f.write({ ...f.grant, expires: at(-1), files: ['../outside.md'], agents: 'unreadable' })
  expect(await f.read({ project: other })).toBeUndefined()
  // A discussion without a project cannot have a grant, so not even the file's state matters.
  f.write('{', 0o644)
  expect(await f.read({ project: '' })).toBeUndefined()
  expect(f.calls()).toBe(0)
})

test('a grant that is not a private file of the owner stops the room, instead of starting it without its evidence', async () => {
  const spoil: Record<string, (f: Fixture) => void> = {
    'readable by others': f => f.write(f.grant, 0o644),
    'writable by the group': f => f.write(f.grant, 0o620),
    'executable': f => f.write(f.grant, 0o700),
    'hard link': f => { f.write(); linkSync(f.file, join(f.home, 'second name')) },
    'symbolic link': f => { f.write(); renameSync(f.file, join(f.home, 'elsewhere.json')); symlinkSync(join(f.home, 'elsewhere.json'), f.file) },
    'dangling link': f => symlinkSync(join(f.home, 'nowhere.json'), f.file),
    'folder': f => mkdirSync(f.file),
    'linked folder': f => { f.write(); renameSync(f.folder, join(f.home, 'moved')); symlinkSync(join(f.home, 'moved'), f.folder) },
    'folder others can write': f => { f.write(); chmodSync(f.folder, 0o777) },
    'not JSON': f => f.write('{"project":'),
    'not an object': f => f.write('null'),
    'no project': f => f.write({ ...f.grant, project: undefined }),
    'a project that is not a full path': f => f.write({ ...f.grant, project: 'project' }),
    'too large': f => f.write({ ...f.grant, padding: 'x'.repeat(70_000) }),
  }
  for (const [name, change] of Object.entries(spoil)) {
    const f = fixture()
    change(f)
    expect(await refusal(f.read()), name).toContain('source.json')
    expect(f.calls(), name).toBe(0)
  }
})

test('a grant lives for a day at most, from the moment it was issued', async () => {
  const f = fixture()
  const day = 24 * 60 * minutes
  for (const [issued, expires, words] of [
    [at(-2 * minutes), at(-minutes), 'expired'], [at(minutes), at(2 * minutes), 'not valid yet'],
    [at(-minutes), at(day), '24 hours'], [at(-300 * day), at(minutes), '24 hours'],
  ]) {
    f.write({ ...f.grant, issued, expires })
    expect(await refusal(f.read())).toContain(words)
  }
  expect(f.calls()).toBe(0)
})

test('a grant for this room must be right in every field, or nothing is read', async () => {
  const f = fixture()
  const { database: db } = f.grant
  const records = (change: Json) => ({ database: { ...db, records: { ...db.records, ...change } } })
  const reference = (change: Json) => ({ database: { ...db, reference: [{ ...db.reference[0], ...change }] } })
  const wrong: [Json, string][] = [
    [{ version: 2 }, 'version'], [{ note: 'anything' }, 'grant'], [{ expires: 'tomorrow' }, 'expires'], [{ issued: undefined }, 'grant'],
    [{ agents: agents.map(id => 'durable:' + id) }, 'agents'], [{ agents: agents.slice(1) }, 'agents'], [{ agents: [...agents, agents[0]] }, 'agents'],
    [{ agents: Array.from({ length: 11 }, (_, i) => (0xa0000000 + i).toString(16)) }, 'agents'],
    ...['/etc/hosts.md', '../outside.md', 'src/../README.md', './README.md', '.env.md', '.notes/plan.md', 'MEMORY.md', 'memory/today.md', 'docs/contacts.json',
      'src/contact.ts', 'credentials.json', 'settings.local.json', 'photo.png', 'a\nb.md', ''].map((file): [Json, string] => [{ files: ['README.md', file] }, 'files.1']),
    [{ files: ['README.md', 'README.md'] }, 'files'],
    ...['-oProxyCommand=x', 'root@evidence-host', 'evidence host', 'host;id', '$(id)', 'host:22', ''].map((ssh): [Json, string] => [{ database: { ...db, ssh } }, 'database.ssh']),
    ...['app.sqlite', '~/app.sqlite', '/srv/../app.sqlite', '/srv//app.sqlite', '/srv/app.sqlite/', '/srv/.app/app.sqlite', '/srv/memory/app.sqlite', '/srv/contacts.sqlite',
      '/etc/passwd', '/srv/app.sqlite?mode=rw', '/srv/a\nb.sqlite'].map((path): [Json, string] => [{ database: { ...db, path } }, 'database.path']),
    ...['sqlite_master', 'jobs; DROP TABLE jobs', 'jobs"', '[jobs]', 'main.jobs', 'two words', '', 'contacts', 'memories', 'api_keys'].map((table): [Json, string] => [records({ table }), 'database.records.table']),
    ...['content"', 'count(*)', '*', 'a b', 'email', 'recruiterPhone', 'password', 'access_token'].map((column): [Json, string] => [records({ columns: ['id', column] }), 'database.records.columns']),
    [records({ id: 'content', columns: ['id', 'notes'] }), 'database.records.id'], [records({ columns: ['id', 'id'] }), 'database.records.columns'], [records({ where: '1=1' }), 'grant'],
    [reference({ columns: [] }), 'database.reference.0.columns'], [reference({ single: 'yes' }), 'database.reference.0.single'], [reference({ columns: ['id', 'phone_number'] }), 'database.reference.0.columns'],
    [{ database: { ...db, reference: [db.reference[1], { table: 'jobs', columns: ['id'] }] } }, 'database.reference.1.table'],
  ]
  for (const [change, field] of wrong) {
    f.write({ ...f.grant, ...change })
    const words = await refusal(f.read())
    expect(words, JSON.stringify(change)).toContain(field)
    // The field is named. What was in it is not repeated.
    expect(words).not.toMatch(/ProxyCommand|passwd|DROP|outside|evidence-host|anything|1=1/)
    expect(words.length).toBeLessThan(280)
  }
  // The same project under another name is a mistake to correct, not someone else's grant.
  symlinkSync(f.project, join(f.home, 'nickname'))
  f.write({ ...f.grant, project: join(f.home, 'nickname') })
  for (const project of [f.project, join(f.home, 'nickname')]) expect(await refusal(f.read({ project }))).toContain('project')
  expect(f.calls()).toBe(0)
  // A room opened through that link is still in this project.
  f.write()
  database(f.path).close()
  expect(await f.read({ project: join(f.home, 'nickname') })).toMatchObject({ records: [{ id: '1' }] })
  renameSync(f.project, join(f.home, 'moved away'))
  const gone = await refusal(f.read())
  expect(gone).toContain('check project')
  expect(gone).not.toContain(f.home)
})

test('106 whole records, the reference rows and the complete files come from a live database that stays as it was', async () => {
  const f = fixture()
  const words = 'Own the editor — e o serviço de busca. 日本語 “quoted”\tand\nnew lines. '
  const rows = Array.from({ length: 106 }, (_, i): [number, string, string | null, string | null, string] => [i + 1,
    JSON.stringify({ title: `Editor ${i + 1}`, url: `https://jobs.example/openings/${4567890100 + i}?for=team&token=${7654321 + i}`, terms: 'Remote. $150,000 - 200,000', description: `${i} ${words.repeat(45)}end-of-${i + 1}` }),
    i % 2 ? `Second look\nreview: "not a column"` : null, i % 3 ? 'Strong fit' : null, `2026-12-${String(i % 28 + 1).padStart(2, '0')}T10:00:00Z`])
  // Some of it is still in the write-ahead log, and one change was never committed.
  const live = database(f.path, rows)
  live.exec("BEGIN; UPDATE jobs SET notes = 'never committed'")
  const files = () => [f.path, f.path + '-wal'].map(path => createHash('sha256').update(readFileSync(path)).digest('hex'))
  const before = files()
  f.write()
  const result = await f.read()
  expect(files()).toEqual(before)
  live.exec('ROLLBACK')
  live.close()
  if (!result) throw Error('Missing evidence')
  expect(result.records.map(r => r.id)).toEqual(rows.map(r => String(r[0])))
  const text = result.records.map(r => JSON.parse(r.text))
  expect(text).toEqual(rows.map(([id, content, notes, review, updated]) => ({ id: String(id), content: JSON.parse(content), notes, review, updated })))
  expect(result.records.reduce((n, r) => n + r.text.length, 0)).toBeGreaterThan(300_000)
  expect(result.records[41].text).toContain('"https://jobs.example/openings/4567890141?for=team&token=7654362"')
  expect(result.reference).toContain('\nREADME.md\n1: # Practical experience\n2: \n3: Ships tools people use.\n')
  expect(result.reference).toContain('\nsrc/resume.ts\n1: export const years = 12\n')
  expect(result.reference).toContain('{"id":"1","content":{"summary":"Builds quiet software"}}')
  expect(result.reference).toContain('{"alias":"editor","job":"1"}')
  expect(result.origin).toMatch(/^Owner-granted read of jobs, profile, urls and 2 project files, \d{4}-\d\d-\d\d \d\d:\d\d UTC$/)
  expect(result.origin).not.toMatch(/evidence-host|app\.sqlite|withheld|\n/)
  expect(JSON.stringify(result)).not.toMatch(/nobody granted|never committed|evidence-host|app\.sqlite/)
  expect(f.calls()).toBe(1)
})

test('ssh gets the same fixed command for every grant, only the alias differs, and the request travels as data', async () => {
  const f = fixture()
  database(f.path).close()
  f.write()
  process.env.EVIDENCE_TEST_SECRET = 'host secret'
  try { await f.read() } finally { delete process.env.EVIDENCE_TEST_SECRET }
  const given = readFileSync(join(f.home, 'args'), 'utf8').split('\0').slice(0, -1)
  expect(given).toEqual(sshArguments('evidence-host'))
  expect(given.map(value => value === 'evidence-host' ? 'another-host' : value)).toEqual(sshArguments('another-host'))
  expect(given.slice(-3, -1)).toEqual(['--', 'evidence-host'])
  for (const option of ['BatchMode=yes', 'StrictHostKeyChecking=yes', 'VerifyHostKeyDNS=no', 'UpdateHostKeys=no', 'NoHostAuthenticationForLocalhost=no', 'NoHostAuthenticationForProxyCommand=no',
    'ClearAllForwardings=yes', 'ForwardAgent=no', 'ForwardX11=no', 'GSSAPIDelegateCredentials=no', 'Tunnel=no', 'PermitLocalCommand=no', 'RemoteCommand=none', 'RequestTTY=no', 'ControlMaster=no', 'ControlPath=none']) {
    expect(given[given.indexOf(option) - 1], option).toBe('-o')
  }
  const command = given.at(-1)!
  // Nothing inside the quotes can end them, whatever shell the far side logs in with.
  expect(command).toMatch(/^python3 -I -B -c '[^'\\]+'$/)
  expect(command).not.toMatch(/jobs|profile|app\.sqlite/)
  const env = readFileSync(join(f.home, 'env'), 'utf8')
  expect(env).not.toContain('host secret')
  expect(env.split('\n').map(line => line.split('=')[0]).filter(name => name && !['HOME', 'USER', 'LOGNAME', 'PATH', 'SSH_AUTH_SOCK', 'PWD', 'SHLVL', '_', '__CF_USER_TEXT_ENCODING'].includes(name))).toEqual([])
})

test('every table is read at one moment, by statements that can only read', async () => {
  const f = fixture()
  database(f.path, [[1, '{"title":"Before"}', 'before', null, 'before']]).close()
  f.write()
  // Another writer commits to both tables between the program's first table and its second.
  writeFileSync(join(f.home, 'wrapper.py'), `
import json, sqlite3, sys
connect, path, said = sqlite3.connect, ${JSON.stringify(f.path)}, []
class Watched:
    def __init__(self, db): self.db = db
    def execute(self, sql, *rest):
        said.append(sql)
        rows = self.db.execute(sql, *rest)
        if "[jobs]" in sql and sql.startswith("SELECT"):
            rows = rows.fetchall()
            other = connect(path)
            other.execute("UPDATE jobs SET notes = 'after'")
            other.execute("UPDATE profile SET content = 'after'")
            other.commit()
            other.close()
        return rows
    def close(self): self.db.close()
def watched(*given, **named):
    said.append([given, named])
    return Watched(connect(*given, **named))
sqlite3.connect = watched
try: exec(compile(sys.argv[1], "program", "exec"), {"__name__": "__main__"})
finally: open(${JSON.stringify(join(f.home, 'said'))}, "w").write(json.dumps(said))
`)
  mkdirSync(join(f.home, 'bin'))
  writeFileSync(join(f.home, 'bin', 'python3'), `#!/bin/sh\nexec '${execFileSync('/bin/sh', ['-c', 'command -v python3'], { encoding: 'utf8' }).trim()}' -I -B '${f.home}/wrapper.py' "$4"\n`)
  chmodSync(join(f.home, 'bin', 'python3'), 0o755)
  const result = await f.read({ script: `PATH='${f.home}/bin':$PATH exec /bin/sh -c "$command"` })
  expect(JSON.parse(result!.records[0].text)).toMatchObject({ content: { title: 'Before' }, notes: 'before' })
  expect(result!.reference).toContain('Builds quiet software')
  expect(result!.reference).not.toContain('after')
  const [connection, ...statements] = JSON.parse(readFileSync(join(f.home, 'said'), 'utf8'))
  expect(connection).toEqual([['file:' + encodeURI(f.path) + '?mode=ro'], { uri: true, timeout: 5, isolation_level: null }])
  expect(statements.slice(0, 3)).toEqual(['PRAGMA query_only = ON', 'PRAGMA trusted_schema = OFF', 'BEGIN'])
  expect(statements.filter((sql: string) => sql.includes('FROM main.'))).toEqual([
    'SELECT [id], [content], [notes], [review], [updated] FROM main.[jobs] ORDER BY [id]',
    'SELECT [id], [content] FROM main.[profile] ORDER BY [id]', 'SELECT [alias], [job] FROM main.[urls] ORDER BY [alias]',
  ])
  expect(statements.every((sql: string) => /^(?:PRAGMA|BEGIN|SELECT)\b/.test(sql))).toBe(true)
})

test('only ordinary tables and columns that are really there are read, whole or not at all', async () => {
  const cases: Record<string, [(db: Database, f: Fixture) => void, string]> = {
    'a view': [(db, f) => { db.exec('CREATE VIEW openings AS SELECT * FROM jobs'); f.grant.database.records.table = 'openings' }, 'table'],
    'a virtual table': [(db, f) => { db.exec('CREATE VIRTUAL TABLE found USING fts5(id, content)'); Object.assign(f.grant.database.records, { table: 'found', columns: ['id', 'content'] }) }, 'table'],
    'a missing table': [db => db.exec('DROP TABLE urls'), 'table'],
    'another spelling': [(_, f) => { f.grant.database.records.table = 'Jobs' }, 'table'],
    'a missing column': [(_, f) => { f.grant.database.records.columns = ['id', 'salary'] }, 'column'],
    'a generated column': [(db, f) => { db.exec("ALTER TABLE jobs ADD COLUMN shown TEXT AS (content || 'x') VIRTUAL"); f.grant.database.records.columns = ['id', 'shown'] }, 'column'],
    'binary data': [db => db.exec("UPDATE jobs SET notes = x'00ff'"), 'binary'],
    'no records': [db => db.exec('DELETE FROM jobs'), 'no records'],
    'two profiles': [db => db.exec("INSERT INTO profile VALUES (2, 'second')"), 'exactly one row'],
    'no profile': [db => db.exec('DELETE FROM profile'), 'exactly one row'],
    'an id that repeats': [(db, f) => { db.exec("INSERT INTO jobs (id, content, updated) VALUES (2, '', '2026-12-01')"); Object.assign(f.grant.database.records, { id: 'updated' }) }, 'id'],
    'an id nobody can cite': [db => db.exec("ALTER TABLE jobs RENAME TO old; CREATE TABLE jobs (id TEXT, content TEXT, notes TEXT, review TEXT, updated TEXT); INSERT INTO jobs (id) VALUES ('a/b c')"), 'id'],
    'an id that is a phone number': [db => db.exec("ALTER TABLE jobs RENAME TO old; CREATE TABLE jobs (id TEXT, content TEXT, notes TEXT, review TEXT, updated TEXT); INSERT INTO jobs (id) VALUES ('204-555-0123')"), 'id'],
    'too much text': [db => db.query('UPDATE jobs SET content = ?').run('x'.repeat(2 * 1024 * 1024)), 'larger'],
    'too many rows': [db => db.exec("WITH RECURSIVE n(i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < 5000) INSERT INTO urls SELECT 'u' || i, i FROM n"), 'larger'],
  }
  await Promise.all(Object.entries(cases).map(async ([name, [change, words]]) => {
    const f = fixture()
    const db = database(f.path)
    change(db, f)
    db.close()
    f.write()
    const said = await refusal(f.read())
    expect(said, name).toContain(words)
    expect(said, name).not.toMatch(/evidence-host|app\.sqlite|openings|salary|found/)
  }))
  const missing = fixture()
  missing.write()
  expect(await refusal(missing.read())).toContain('path')
  const linked = fixture()
  database(join(linked.home, 'real.sqlite')).close()
  symlinkSync(join(linked.home, 'real.sqlite'), linked.path)
  linked.write()
  expect(await refusal(linked.read())).toContain('path')
  const broken = fixture()
  writeFileSync(broken.path, 'not a database, and long enough to be looked at '.repeat(50))
  broken.write()
  expect(await refusal(broken.read())).toContain('SQLite')
}, 20_000)

test('a failed, noisy, cut or oversized answer is an error in fixed words, never a room without evidence', async () => {
  const f = fixture()
  database(f.path).close()
  f.write()
  const leak = 'leaked detail from evidence-host /srv/app.sqlite'
  for (const [script, words] of [
    [`echo '${leak}' >&2; exit 255`, 'reach'], [`echo '${leak}' >&2; exit 127`, 'python3'], [`echo '${leak}'; exit 1`, 'did not finish'],
    [`echo '${leak}'`, 'unexpected'], [`echo '"${leak}"'`, 'unexpected'], ['true', 'unexpected'], ["echo '[]'", 'unexpected'], ["echo '[[],[],[]]'", 'no records'],
    [`echo '${leak}'; exec /bin/sh -c "$command"`, 'unexpected'], [`/bin/sh -c "$command" | head -c 40`, 'unexpected'],
    [`echo '[[["1","a","b","c"]],[["1","x"]],[]]'`, 'unexpected'], [`echo '[[[1,"a","b","c","d"]],[["1","x"]],[]]'`, 'unexpected'],
    ['exec yes', 'larger'],
  ]) {
    const said = await refusal(f.read({ script }))
    expect(said, script).toContain(words)
    expect(said).not.toMatch(/leaked|evidence-host|app\.sqlite/)
  }
  const missing = readSources(f.root, f.project, agents, new AbortController().signal, join(f.home, 'no such ssh'))
  expect(await refusal(missing)).toContain('ssh')
})

test('stopping the room, or the grant running out, ends the connection at once', async () => {
  const f = fixture()
  const hang = `echo $$ > '${f.home}/pid'; exec sleep 60`
  const alive = async () => {
    await delay(50)
    try { process.kill(Number(readFileSync(join(f.home, 'pid'), 'utf8')), 0); return true } catch { return false }
  }
  f.write()
  const stop = new AbortController()
  const reading = f.read({ signal: stop.signal, script: hang })
  while (!existsSync(join(f.home, 'pid'))) await delay(5)
  expect(await alive()).toBe(true)
  stop.abort(Error('The owner cancelled the conference.'))
  expect(await refusal(reading)).toBe('The owner cancelled the conference.')
  expect(await alive()).toBe(false)
  const called = f.calls()
  await expect(f.read({ signal: stop.signal })).rejects.toThrow('The owner cancelled')
  expect(f.calls()).toBe(called)
  f.write({ ...f.grant, expires: at(700) })
  expect(await refusal(f.read({ script: hang }))).toContain('expired')
  expect(await alive()).toBe(false)
})

test('a room that stops, or a grant that runs out, while the files are read contacts nobody', async () => {
  const f = fixture()
  f.write()
  const stop = new AbortController()
  const reading = f.read({ signal: stop.signal })
  stop.abort(Error('The owner cancelled the conference.'))
  expect(await refusal(reading)).toBe('The owner cancelled the conference.')
  writeFileSync(join(f.project, 'README.md'), 'sk-a'.repeat(450_000))
  f.write({ ...f.grant, expires: at(25) })
  // A program that is not there would be reported, had anyone tried to start it.
  expect(await refusal(readSources(f.root, f.project, agents, new AbortController().signal, join(f.home, 'no such ssh')))).toContain('expired')
  expect(f.calls()).toBe(0)
})

test('a grant the owner changes or removes during the read releases nothing', async () => {
  for (const change of [(f: Fixture) => `rm '${f.file}'`, (f: Fixture) => `printf ' ' >> '${f.file}'`, (f: Fixture) => `chmod 644 '${f.file}'`]) {
    const f = fixture()
    database(f.path).close()
    f.write()
    expect(await refusal(f.read({ script: `${change(f)}; exec /bin/sh -c "$command"` }))).toContain('source.json')
    expect(f.calls()).toBe(1)
  }
})

test('a reference file is complete or refused, and never reached through a link', async () => {
  const f = fixture()
  database(f.path).close()
  const long = 'word '.repeat(2000) + 'the very end'
  writeFileSync(join(f.project, 'README.md'), `\ufefffirst\r\n${long}\r\n\r\nlast without a newline`)
  f.write()
  const { reference } = (await f.read())!
  expect(reference).toContain(`\nREADME.md\n1: first\n2: ${long}\n3: \n4: last without a newline\n`)
  // A citation of a line in it can be checked, for exactly the lines that are there and say something.
  expect(['README.md:1', 'README.md:4', 'src/resume.ts:1'].map(source => referenceLine(reference, source))).toEqual(['first', 'last without a newline', 'export const years = 12'])
  expect(long.startsWith(referenceLine(reference, 'README.md:2')!)).toBe(true)
  for (const source of ['README.md:0', 'README.md:3', 'README.md:5', 'README.md:01', 'resume.ts:1', 'README.md', ':1', 'record:1', 'urls:1']) expect(referenceLine(reference, source), source).toBeUndefined()
  const spoil: Record<string, (file: string) => void> = {
    missing: file => rmSync(file),
    'a symbolic link': file => { renameSync(file, join(f.home, 'outside.md')); symlinkSync(join(f.home, 'outside.md'), file) },
    'a hard link': file => { writeFileSync(file, 'text'); linkSync(file, join(f.home, 'twice.md')) },
    'a folder': file => { rmSync(file); mkdirSync(file) },
    'binary': file => writeFileSync(file, 'text\0more'),
    'not UTF-8': file => writeFileSync(file, Buffer.from([0x74, 0xff, 0xfe, 0x74])),
    'too large': file => writeFileSync(file, 'x'.repeat(2 * 1024 * 1024 + 1)),
  }
  for (const [name, change] of Object.entries(spoil)) {
    rmSync(join(f.project, 'README.md'), { recursive: true, force: true })
    writeFileSync(join(f.project, 'README.md'), 'text')
    const called = f.calls()
    change(join(f.project, 'README.md'))
    const said = await refusal(f.read())
    expect(said, name).toContain('files.0')
    expect(said, name).not.toContain('README')
    expect(f.calls(), name).toBe(called)
  }
})

test('what is withheld never moves a line, and dates, amounts and plain numbers are not taken for phone numbers', async () => {
  const f = fixture()
  database(f.path).close()
  const kept = ['555', '123', '4567', '+1', '555 123', '4567 890', 'Mobile: 2019 - 2023', 'Cell 2026-12-24', '## Mobile', '', '2019-2023', 'Paid $150,000 - 200,000 for 1024 768 32',
    'https://jobs.example/phone/12345678901/555-123-4567?gh_jid=5551234567', 'secret:', 'rotation', 'follow @maker', 'three@0.160.0/build']
  writeFileSync(join(f.project, 'README.md'), [...kept, 'Tel. 204 555 0123', '-----BEGIN RSA PRIVATE KEY-----', 'AAAA', 'the key never ends', 'last'].join('\n'))
  f.write()
  const { reference } = (await f.read())!
  const lines = reference.split('README.md\n')[1].split('\n\nsrc/')[0].split('\n')
  expect(lines.slice(0, kept.length)).toEqual(kept.map((line, i) => `${i + 1}: ${line}`))
  expect(lines.slice(kept.length)).toEqual(['18: Tel. [withheld]', '19: [withheld]', '20: [withheld]', '21: [withheld]', '22: [withheld]'])
})

test('a grant may name no files and no reference tables', async () => {
  const f = fixture()
  database(f.path).close()
  delete f.grant.database.reference
  f.write({ ...f.grant, files: [] })
  const { records, reference, origin } = (await f.read())!
  expect(records.map(r => r.id)).toEqual(['1'])
  expect(reference).toBe('')
  expect(origin).toMatch(/^Owner-granted read of jobs, \d{4}-/)
})

test('files that are too much for one room are refused before anything is contacted', async () => {
  const f = fixture()
  for (const file of ['README.md', 'src/resume.ts']) writeFileSync(join(f.project, file), 'x'.repeat(1.5 * 1024 * 1024))
  f.write()
  expect(await refusal(f.read())).toContain('larger')
  expect(f.calls()).toBe(0)
})

test('keys, mail addresses and phone numbers are withheld where they stand; links, numbers and wording are not touched', async () => {
  const f = fixture()
  const key = '-----BEGIN PRIVATE KEY-----\nAAAAB3NzaC1yc2E\nAAAAB3NzaC1yc2E\n-----END PRIVATE KEY-----'
  database(f.path, [[1, `{"title":"Security engineer","url":"https:\\/\\/jobs.example\\/apply?id=5551234567\\u0026token=4567890","requisition":12345678901234567890,"rate":1.10,
      "contact":{"name":"Robin Example"},"recruiterEmail":"robin@jobs.example","phone":5551234567,"email":null,
      "description":"Write to robin@jobs.example or call +1 (555) 123-4567.\\nYou will own secret rotation and passwordless login."}`,
    `Call 555-123-4567 before 2026-12-24. Use sk-${'a1'.repeat(20)}`, key, '2026-12-01'],
    [2, '{"robin@jobs.example":"asked twice","url":"https://jobs.example/2"}', '{"not JSON', '[1, 2', '']]).close()
  writeFileSync(join(f.project, 'README.md'), `mail: sam.example+work@mail.example\nTel: 5551234567, (11) 91234-5678\n${key}\napiKey: "abcdef123456"\nhttps://sam:hunter22@git.example/x.git\nLed password-free login. 2019-2023, 106 rows, icon@2x.png\n`)
  f.write()
  const { records, reference, origin } = (await f.read())!
  const text = records[0].text
  const row = JSON.parse(text)
  expect(text).toContain('"url":"https://jobs.example/apply?id=5551234567&token=4567890"')
  expect(text).toContain('"requisition":12345678901234567890,"rate":1.10')
  expect(row.content).toMatchObject({ title: 'Security engineer', contact: '[withheld]', recruiterEmail: '[withheld]', phone: '[withheld]', email: null,
    description: 'Write to [withheld] or call [withheld].\nYou will own secret rotation and passwordless login.' })
  expect(row.notes).toBe('Call [withheld] before 2026-12-24. Use [withheld]')
  expect(row.review).toBe('[withheld]\n[withheld]\n[withheld]\n[withheld]')
  // A detail can hide in a key as well. Then the whole value goes in as text, and its link still reads the same.
  expect(records[1].text).toContain('[withheld]')
  expect(records[1].text).toContain('https://jobs.example/2')
  expect(JSON.parse(records[1].text)).toMatchObject({ notes: '{"not JSON', review: '[1, 2', updated: '' })
  expect(reference).toContain('1: mail: [withheld]\n2: Tel: [withheld], [withheld]\n3: [withheld]\n4: [withheld]\n5: [withheld]\n6: [withheld]\n7: apiKey: "[withheld]"\n8: https://[withheld]@git.example/x.git\n9: Led password-free login. 2019-2023, 106 rows, icon@2x.png\n')
  expect(JSON.stringify([records, reference])).not.toMatch(/robin@|sam\.example|hunter22|AAAAB3|5551234567[^&]|123-4567|91234|a1a1a1|abcdef123456|Robin Example/)
  expect(origin).toMatch(/\d+ private details withheld/)
})

test('a posting keeps its exact link, and a detail next to a link is still found', () => {
  for (const kept of [
    'https://www.linkedin.example/jobs/view/software-engineer-at-t-mobile-4012345678', 'https://jobs.example/regina-sk-senior-software-developer-12345',
    'https://jobs.example/mobile/555-123-4567/apply?gh_jid=5551234567&token=4567890', 'https://jobs.example/@team/three@0.160.0/x', 'https://maps.example/@45.5017,-73.5673,15z',
    'Standard bearer responsibilities, 40 hours', 'Rate 1.10, budget 100 000, ticket 2026-1204, port 8080', 'color #5551234567, sha 4012345678901234', 'import x from "@scope/name"', 'a@2x.png',
    'const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b', 'patches/some-package@16.0.1.patch', 'M10 120 C720 106 800 120 1000 134',
  ]) expect(withhold(kept)).toBe(kept)
  for (const [given, left] of [
    ['[https://x.example/a](tel:5551234567)', '[https://x.example/a](tel:[withheld])'], ["['https://x.example/a','555-123-4567']", "['https://x.example/a','[withheld]']"],
    ['https://x.example/a,555-123-4567', 'https://x.example/a,[withheld]'], ['https://x.example/apply?email=robin@jobs.example&id=7', 'https://x.example/apply?email=[withheld]&id=7'],
    ['Phone/WhatsApp: 5551234567', 'Phone/WhatsApp: [withheld]'], ['Mobile number 07700 900123', 'Mobile number [withheld]'], ['+44 20 7946 0958 or 010-1234-5678', '[withheld] or [withheld]'],
    ['(204) 555-0123, 204 555-0123, 1 204 555 0123 or 204.555.0123 24/7', '[withheld], [withheld], [withheld] or [withheld] 24/7'], ['robin@163.example, r.o+b@mail.jobs.example', '[withheld], [withheld]'],
    ['Tel\u202f: 01\u202f23\u202f45\u202f67\u202f89', 'Tel\u202f: [withheld]'], ['Authorization: Bearer abc123def456ghi', 'Authorization: Bearer [withheld]'],
    [`token ghp_${'a1B2'.repeat(9)} and sk-ant-api03-${'x-9_'.repeat(9)}`, 'token [withheld] and [withheld]'], ['export API_KEY=abcdef123456', 'export API_KEY=[withheld]'],
  ]) expect(withhold(given)).toBe(left)
})

test('names decide what stays closed: secrets, contacts, hidden files and an agent\u2019s memory, not code or documents about them', () => {
  const closed = ['.env', 'src/.cache/a.ts', 'docs/secrets.md', 'config/api-key.json', 'settings.local.json', 'MEMORY.md', 'memory/today.md', 'agent-memory.md', 'projectMemory.json', 'notes/memory-bank/plan.md',
    'memory_2026-12-24.md', 'long-term-memory/a.txt', 'contacts.json', 'docs/Contact Info.md', 'address-book.txt', 'people/phonebook.yaml', 'src/contact.ts', 'src/contactInfo.ts']
  const open = ['README.md', 'src/memory.ts', 'src/memory/heap.rs', 'docs/memory-management.md', 'docs/shared-memory.md', 'src/contacts/form.tsx', 'src/resume.ts', 'docs/environment.md', 'src/tokenizer.ts', 'content/about.md']
  expect(closed.filter(path => !privatePath(path))).toEqual([])
  expect(open.filter(privatePath)).toEqual([])
  expect(['email', 'recruiterEmail', 'phone_number', 'contact', 'contact-info', 'password', 'apiKey', 'access_token', 'token', 'clientSecret'].filter(name => !privateField(name))).toEqual([])
  expect(['id', 'content', 'notes', 'review', 'updated', 'alias', 'contact_type', 'max_tokens', 'emailed', 'headphones', 'title'].filter(privateField)).toEqual([])
  expect(['contacts', 'user_contacts', 'memories', 'agent_memory', 'phone_numbers', 'credentials'].filter(name => !privateTable(name))).toEqual([])
  expect(['jobs', 'urls', 'profile', 'postings', 'memory_usage'].filter(privateTable)).toEqual([])
})
