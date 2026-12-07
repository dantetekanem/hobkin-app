import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nameCommand, shortCommand } from '../src/features/agent-activity/command-label.ts'

const running = (command: string) => nameCommand(command)?.running ?? null

test('a test run says Testing, the same while it runs and once done, with the leading cd left out of what follows', () => {
  assert.deepEqual(nameCommand('cd /Users/someone/app/packages/hobkin && bun test test/pool-placement.test.mjs'), {
    running: 'Testing',
    done: 'Testing',
    rest: 'bun test test/pool-placement.test.mjs',
  })
  for (const command of [
    'bun test', 'bun run test', 'npm test', 'npm t', 'npm run test', 'pnpm test', 'pnpm run test:unit', 'pnpm --filter web test', 'yarn test',
    'pytest -q tests/test_api.py', 'python -m pytest', 'uv run pytest', 'cargo test --workspace', 'go test ./...', 'rspec spec/models',
    'bundle exec rspec', 'bin/rails test test/models/user_test.rb', 'rails test:system', 'vitest run src', 'npx vitest', 'jest --watch=false',
    'npx playwright test', 'node --test test/a.test.mjs', 'bun test --timeout 30000 --parallel=4 ui/test/command-label.test.ts',
  ]) assert.equal(running(command), 'Testing', command)
})

test('env assignments, runners that only start the command and any number of leading cds are passed over', () => {
  const rest = 'CI=1 NODE_OPTIONS="--max-old-space-size=4096" bun test a'
  assert.deepEqual(nameCommand(rest), { running: 'Testing', done: 'Testing', rest }, 'what is shown keeps its env assignments')
  assert.equal(running('cd "/tmp/my app" && env DEBUG=1 time npx jest'), 'Testing')
  assert.equal(nameCommand('cd a && cd b; bun test')?.rest, 'bun test')
  assert.equal(nameCommand('cd a &&\n  bun test 2>&1 | tail -20')?.rest, 'bun test 2>&1 | tail -20')
})

test('type checks, builds, installs, lint and format are named by what they do', () => {
  const cases = {
    'Check types': ['tsc --noEmit', 'npx tsc -p tsconfig.json', 'bun run typecheck', 'bun --bun tsc -p tsconfig.json --noEmit', 'pnpm typecheck', 'npm run type-check'],
    Build: ['bun run build', 'npm run build', 'pnpm build', 'yarn build:ui', 'bun build ./src/index.ts', 'cargo build --release', 'go build ./cmd/app', 'vite build'],
    'Install packages': ['bun install', 'bun add -d zod', 'npm ci', 'npm i', 'pnpm install --frozen-lockfile', 'yarn', 'yarn add react', 'pip install -r requirements.txt', 'bundle install', 'brew install ripgrep', 'cargo add serde', 'go get ./...', 'uv sync', 'npx playwright install'],
    Lint: ['eslint .', 'bun run lint', 'pnpm lint:fix', 'rubocop -a', 'ruff check .', 'cargo clippy', 'go vet ./...', 'biome check src'],
    Format: ['prettier --write .', 'bun run format', 'cargo fmt', 'gofmt -w .', 'ruff format', 'biome format --write src', 'black .'],
  }
  for (const [words, commands] of Object.entries(cases)) for (const command of commands) assert.equal(running(command), words, command)
  assert.equal(nameCommand('bun install')?.done, 'Install packages')
})

test('git is named by its command, past the options before it, and one it does not know says it runs', () => {
  const said = ['status --short', 'diff --stat', 'log --oneline -5', 'show HEAD', 'commit -m "Fix it"', 'push origin main', 'pull --rebase', 'fetch origin', 'checkout -b fix'].map((rest) => running(`git ${rest}`))
  assert.deepEqual(said, ['Check status', 'Read the diff', 'Read history', 'Read a commit', 'Commit', 'Push', 'Pull', 'Fetch', 'Check out'])
  assert.equal(running('git -C packages/hobkin --no-pager log -3'), 'Read history')
  assert.equal(nameCommand('git commit -m "Ship"')?.done, 'Commit')
  assert.equal(running('git rebase -i main'), 'Run', 'one it does not know still runs')
})

test('searches, reads and GitHub are named, and a cat, head or sed that writes a file is no read, only a run', () => {
  for (const command of ['rg -n "useStill" ui/src', 'grep -rn foo .', 'find . -name "*.ts"', 'git grep -n TODO']) assert.equal(running(command), 'Search', command)
  for (const command of ['cat package.json', "sed -n '1,80p' src/app.ts", 'head -40 README.md', 'tail -n 20 log.txt', 'wc -l src/*.ts', 'cat a.txt 2>/dev/null | jq .']) {
    assert.equal(running(command), 'Read', command)
  }
  for (const command of ["cat > notes.md <<'EOF'\nhello\nEOF", "sed -i '' 's/a/b/' x.ts", 'head -5 a > b']) assert.equal(running(command), 'Run', command)
  assert.deepEqual(nameCommand('gh pr view 12 --json title'), { running: 'Use GitHub', done: 'Use GitHub', rest: 'gh pr view 12 --json title' })
  assert.deepEqual(nameCommand('hobkin browser open https://leonardopereira.com'), {
    running: 'Hobkin Browser',
    done: 'Hobkin Browser',
    rest: 'hobkin browser open https://leonardopereira.com',
  })
  assert.equal(running("hobkin browser batch 'open https://example.com' 'read --all'"), 'Hobkin Browser')
})

test('a command it does not know still says it runs, in its own row, without the cd before it', () => {
  // The user, 2026-12-03: "the 'Running env' should be in the box the cd was".
  assert.deepEqual(nameCommand('cd /tmp && ./deploy.sh --prod'), { running: 'Run', done: 'Run', rest: './deploy.sh --prod' })
  for (const command of ['ls -la', 'echo hi', 'bun run dev', 'npm start', '(cd a && bun test)', 'constructor', 'toString']) {
    assert.deepEqual([nameCommand(command)?.running, nameCommand(command)?.rest], ['Run', command], command)
  }
  for (const command of ['cd /tmp', '', '   ']) assert.equal(nameCommand(command), null, `${command}: nothing runs`)
})

test("env's own options are passed over to find the command", () => {
  const command = 'env -u HOBKIN_TURN -u HOBKIN_HOME CI=1 bun test --timeout 30000 host/test/pool.test.ts'
  assert.deepEqual(nameCommand(`cd /Users/someone/app && ${command}`), { running: 'Testing', done: 'Testing', rest: command })
  assert.equal(nameCommand('env -i PATH=/bin git status')?.running, 'Check status')
})

test('a command shows as its first line, cut at 80 characters, with a mark where more was left out', () => {
  assert.equal(shortCommand('bun test a'), 'bun test a')
  assert.equal(shortCommand('bun test a\nbun test b'), 'bun test a …')
  assert.equal(shortCommand(`bun test ${'x'.repeat(100)}`), `bun test ${'x'.repeat(71)} …`)
})
