import { Check, Circle, Copy, LoaderCircle, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { HEX_DOWNLOAD, hexNeed, SETUP_NEED_GROUPS, type ProgramSignIn, type SetupFix, type SetupNeed, type SetupNeedGroup } from '#shared/protocol/setup.ts'
import { bindSetupMacRecord } from '@/app/setup-mac-window.ts'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { HexProgress } from '@/features/voice/HexProgress.tsx'
import { runCommand, useHost } from '@/lib/host/index.ts'
import { inMacWindow } from '@/lib/native.ts'
import { openAddress } from '@/lib/open-link.ts'
import { cn } from '@/lib/utils.ts'
import { MacPermissions } from './MacPermissions.tsx'
import { copyText, useCopied } from './copy.ts'

const GROUP_NAMES: Record<SetupNeedGroup, string> = {
  run: 'Needed to run',
  code: 'For code work',
  features: 'Features',
  optional: 'Optional',
}

/** The groups hobkin cannot do without: a need missing there is marked as wrong, and elsewhere only as not there. */
const NEEDED: readonly SetupNeedGroup[] = ['run', 'code']

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** A fix the window runs itself, through one of the setup's own install commands. */
type SetupInstall = Extract<SetupFix, { kind: 'install' } | { kind: 'install-package' }>
/** A program's install or sign-in, which keeps a line to copy for when the press fails. */
type ProgramFix = Extract<SetupFix, { kind: 'install-program' } | { kind: 'sign-in-program' }>

const isProgramFix = (fix: SetupFix | null): fix is ProgramFix => fix?.kind === 'install-program' || fix?.kind === 'sign-in-program'

/** Runs one of the setup's own installs. A TLA+ setup that did not go through says why, as a failed install does. */
async function install(fix: SetupInstall): Promise<void> {
  if (fix.kind === 'install-package') {
    await runCommand('setup.install-package', { name: fix.name })
    return
  }

  switch (fix.what) {
    case 'node':
      await runCommand('setup.install-node')
      return
    case 'pi':
      await runCommand('setup.install-pi')
      return
    case 'hex':
      await runCommand('setup.install-hex')
      return
    case 'proof-tools': {
      const { ok, partial, message } = await runCommand('setup.install-proof-tools')
      if (partial) throw Error('Model checks are ready. Retry to install TLAPS for proofs.')
      if (!ok) throw Error(message)
    }
  }
}

/** Words to copy, cut to the room they have, with a button that copies them whole. */
function TextToCopy({ text, className, label, remedy }: { text: string; className?: string; label: string; remedy?: string }) {
  const [copied, setCopied] = useCopied()
  return (
    <div className={cn('flex h-7 min-w-0 items-center gap-1 rounded-lg bg-code-bg pr-0.5 pl-2 text-code-text', className)} title={text}>
      <code className="min-w-0 flex-1 truncate font-mono text-[11.5px] select-text">{text}</code>
      <button
        type="button"
        autoFocus={!remedy}
        aria-label={copied ? 'Copied' : label}
        data-setup-mac-remedy={remedy}
        data-setup-mac-control={remedy ? 'copy' : undefined}
        onClick={() => copyText(text, setCopied)}
        className="grid size-6 shrink-0 place-items-center rounded-md outline-offset-1 transition-[transform,background-color] duration-[140ms] ease-out hover:bg-surface-2 active:scale-[0.97]"
      >
        {copied ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
      </button>
    </div>
  )
}

/** The code a sign-in page asks for, pasted here and passed to the program with Enter. */
function CodeToPaste({ onPaste }: { onPaste: (code: string) => void }) {
  const [code, setCode] = useState('')
  return (
    <Input
      value={code}
      aria-label="Code from the sign-in page"
      placeholder="Paste code"
      className="h-7 w-[124px] font-mono text-[11.5px] md:text-[11.5px]"
      onChange={(event) => setCode(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || !code.trim()) return
        event.preventDefault()
        onPaste(code.trim())
        setCode('')
      }}
    />
  )
}

/** A program's sign-in under way, and the row it belongs to. */
interface SigningIn {
  id: string
  prompt: ProgramSignIn
}

interface NeedRowProps {
  need: SetupNeed
  /** This row's press is running. */
  fixing: boolean
  /** Another press is running, so this one waits. */
  waiting: boolean
  /** In the full setup one explicit press covers both steps. A review's Install stays install-only. */
  connectAfterInstall: boolean
  /** Offer a retry for GitHub or a line to copy for another program. */
  failed: boolean
  /** This row's press opened an installer that finishes in its own window (Apple's, for git). */
  opened: boolean
  /** This row's program is signing in. */
  signingIn: ProgramSignIn | null
  onFix: (need: SetupNeed) => void
  onPaste: (code: string) => void
  onCancel: () => void
}

function NeedMark({ need }: { need: SetupNeed }) {
  if (need.found) return <Check className="size-4 text-ok-fg" aria-hidden="true" />
  if (NEEDED.includes(need.group)) return <X className="size-4 text-destructive" aria-hidden="true" />
  return <Circle className="size-3 text-border-strong" aria-hidden="true" />
}

/** What the row says under its name: what needs it, then what to do in a sign-in, or what its press installs. */
function aboutLine({ need, opened, signingIn, fixing, connectAfterInstall }: Pick<NeedRowProps, 'need' | 'opened' | 'signingIn' | 'fixing' | 'connectAfterInstall'>): string {
  if (signingIn?.code) return 'Copy the code, open GitHub and enter it there. Hobkin checks your sign-in automatically.'
  if (signingIn) return 'Sign in on the page in your browser. If it shows a code, paste it here.'
  if (need.found) return need.id === 'gh' ? 'Signed in to GitHub' : need.neededBy
  if (fixing && need.id === 'gh' && need.fix?.kind === 'sign-in-program') return 'Requesting a one-time code from GitHub…'
  if (opened) return "Apple's installer is open. When it finishes, press Look again."
  if (connectAfterInstall && need.fix?.kind === 'install-program') {
    return `${need.neededBy}. ${need.fix.says} Approve a code to sign in and let Git use this account for github.com over HTTPS.`
  }
  if (isProgramFix(need.fix)) return `${need.neededBy}. ${need.fix.says}`
  return need.neededBy
}

const PRESS_WORDS: Record<Exclude<SetupFix['kind'], 'command'>, [idle: string, busy: string]> = {
  install: ['Install', 'Installing'],
  'install-package': ['Install', 'Installing'],
  'install-program': ['Install', 'Installing'],
  'sign-in': ['Connect', 'Connect'],
  'sign-in-program': ['Sign in', 'Starting'],
}

/** The fix at the end of a row: what a sign-in under way needs, a line to copy, or a button for the setup's own fix. */
function FixControl({ need, fixing, waiting, failed, signingIn, connectAfterInstall, onFix, onPaste, onCancel }: NeedRowProps) {
  const { fix } = need
  if (!fix) return null

  if (signingIn) {
    const open = (
      <Button variant="outline" size="sm" onClick={() => openAddress(signingIn.url)}>
        {signingIn.code ? 'Open GitHub' : 'Open page'}
      </Button>
    )
    return (
      <div className="flex shrink-0 items-center gap-1.5">
        {signingIn.code ? <TextToCopy text={signingIn.code} label="Copy the code" className="w-[112px]" /> : null}
        {signingIn.pastes ? <CodeToPaste onPaste={onPaste} /> : null}
        <div data-setup-options="needs" className="flex items-center gap-1.5">
          {open}
          <Button variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        </div>
      </div>
    )
  }
  if (fix.kind === 'command') return <TextToCopy remedy={need.id} text={fix.command} label={`Copy ${fix.command}`} className="max-w-[210px]" />
  if (failed && need.id !== 'gh' && isProgramFix(fix)) return <TextToCopy remedy={need.id} text={fix.byHand} label={`Copy ${fix.byHand}`} className="max-w-[210px]" />

  const [idle, busy] = PRESS_WORDS[fix.kind]
  const retryLogin = failed && need.id === 'gh' && fix.kind === 'sign-in-program'
  const label = connectAfterInstall ? 'Install & sign in' : retryLogin ? 'Retry sign-in' : need.id === 'hex' ? (need.problem ? 'Retry' : 'Install Hex') : idle
  return (
    <Button variant="outline" size="sm" className="min-w-[76px]" data-setup-mac-remedy={need.id} data-setup-mac-control={fix.kind === 'sign-in' ? 'connect' : fix.kind === 'sign-in-program' ? 'sign-in' : 'install'} disabled={fixing || waiting} onClick={() => onFix(need)}>
      {fixing ? busy : label}
    </Button>
  )
}

/** Keep GitHub's approval steps and the pinned dictation row readable even in the small setup panel. */
function NeedRow(props: NeedRowProps & { focused?: boolean }) {
  const { need, focused } = props
  const about = aboutLine(props)
  const github = need.id === 'gh'
  const working = github && props.fixing
  const installed = github && !need.found && (need.fix?.kind === 'sign-in-program' || !!need.version)
  const grows = focused || github || need.id === 'hex'
  return (
    <li className={cn('flex items-center gap-3 px-2', grows ? 'min-h-[58px] py-1' : 'h-[58px]', focused && 'flex-wrap')}>
      <span className="grid size-5 shrink-0 place-items-center">
        {working ? <LoaderCircle className="tale-spin size-4" aria-hidden="true" /> : <NeedMark need={need} />}
      </span>
      <div className={cn('min-w-0 flex-1', focused && 'basis-[calc(100%-2rem)]')}>
        <div className={cn('flex items-baseline gap-1.5', (focused || github) && 'flex-wrap')}>
          {/* What is wrong gives way first, so the name always shows whole; its tooltip has it all. */}
          <span className="max-w-full shrink-0 truncate font-heading text-[13.5px] font-medium">{need.name}</span>
          {need.version ? <span className="shrink-0 font-mono text-[11.5px] text-muted-foreground">{need.version}</span> : null}
          {installed && <span className="text-[12px] text-muted-foreground">· Installed</span>}
          {need.id === 'hex' ? <HexDetail need={need} /> : need.problem && !working ? (
            <span className={cn('min-w-0 text-[12px] text-muted-foreground', !github && 'truncate', NEEDED.includes(need.group) && 'text-destructive')} title={need.problem}>
              · {need.problem}
            </span>
          ) : null}
        </div>
        <p role={focused || github ? 'status' : undefined} className={cn('text-[12px] leading-[16px] text-muted-foreground', !grows && 'line-clamp-2')} title={focused ? undefined : about}>
          {about}
        </p>
      </div>
      {need.id !== 'hex' && !working && !installed && <span className="sr-only">{need.found ? 'found' : 'missing'}</span>}
      <FixControl {...props} />
    </li>
  )
}

function HexDetail({ need }: { need: SetupNeed }) {
  const installing = useHost(state => state.hex === 'installing')
  if (installing) return <span className="text-[12px]"><HexProgress /></span>
  return (
    <span role="status" className={cn('text-[12px] text-muted-foreground', need.found && 'text-ok-fg')}>
      {need.found ? 'Ready' : need.fix ? (need.problem ? `${need.problem} · ${HEX_DOWNLOAD}` : HEX_DOWNLOAD) : need.problem}
    </span>
  )
}

interface NeedsReviewProps {
  /** Keep the optional dictation choice beside Go on in the story. */
  onboarding?: boolean
  /** A failed review needs just GitHub, not another full setup or a check of every program. */
  only?: 'gh'
  /** The model sign-in's fix. A GitHub-only check never offers it. */
  onSignIn?: () => void
  /** Wait for installs and for an explicitly requested GitHub connection to finish or be cancelled. */
  onBusy?: (busy: boolean) => void
  /** Buttons after Look again, such as the one that goes on. */
  children?: ReactNode
  /** How tall the list may grow before it scrolls, where its frame does not set it. */
  listClassName?: string
}

const withId = (ids: ReadonlySet<string>, id: string) => new Set([...ids, id])

const includesSignIn = (need: SetupNeed, only?: 'gh') =>
  !only && need.id === 'gh' && need.fix?.kind === 'install-program' && need.fix.name === 'gh'

/**
 * Everything hobkin needs on this Mac, read from the host (`setup.needs`): each thing with what needs it, found or
 * missing, its version, and its fix, which is the setup's own install, its sign-in, a program's install or sign-in, or
 * a command to copy. GitHub stays in the window for retry. Nothing installs but on a press. Look again reads it all
 * again. See _specs/025-onboarding.
 */
export function NeedsReview(props: NeedsReviewProps) {
  // An install or challenge from a previous Mac cannot continue on the next connection.
  const session = useHost(state => state.link === 'lost' ? null : `${state.epoch}:${state.home}`)
  if (session === null) return <div role="status">Waiting for Hobkin to reconnect. {props.children}</div>
  return <MacReview key={session} {...props} />
}

function MacReview({ onboarding = false, only, onSignIn, onBusy, children, listClassName }: NeedsReviewProps) {
  const review = useRef<HTMLDivElement>(null)
  const [measured, setNeeds] = useState<SetupNeed[] | null>(null)
  const hex = useHost(state => only ? undefined : state.hex)
  // The host sends progress independently of the slower, whole-Mac review.
  const needs = useMemo(() => measured?.flatMap(need =>
    need.id !== 'hex' ? [need] : hex ? [hexNeed(hex)] : [],
  ) ?? null, [measured, hex])
  const [reading, setReading] = useState(false)
  const [revision, setRevision] = useState(0)
  const [fixing, setFixing] = useState<string | null>(null)
  // The full diagnostic stays outside the scrolling tool list, above the footer controls.
  const [trouble, setTrouble] = useState<string | null>(null)
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set())
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const [signingIn, setSigningIn] = useState<SigningIn | null>(null)
  // One press owns its install, any sign-in, and the checks between them.
  const attempt = useRef(0)
  const active = useRef<ProgramSignIn | null>(null)
  const release = useRef<(() => void) | null>(null)
  const finish = () => {
    setFixing(null)
    release.current?.()
    release.current = null
  }
  useLayoutEffect(() => () => {
    attempt.current++
    release.current?.()
    release.current = null
    if (active.current) {
      const { name, attempt } = active.current
      void runCommand('setup.sign-in-program-cancel', { name, attempt }).catch(() => {})
    }
  }, [])
  useLayoutEffect(() => {
    const node = review.current
    if (node) return bindSetupMacRecord(node, { needs, reading, busy: fixing !== null || signingIn !== null, failed: trouble?.startsWith('I could not look:') ?? false, opened })
  }, [needs, reading, fixing, signingIn, trouble, opened])

  const read = useCallback(async (target = only) => {
    const checking = attempt.current
    setReading(true)
    if (only) setNeeds(null)
    try {
      const { needs } = await runCommand('setup.needs', target ? { only: target } : {})
      if (checking !== attempt.current) return
      if (!target) {
        setNeeds(needs)
        return
      }
      const github = needs.find(need => need.id === target)
      if (!github) throw Error('GitHub did not answer. Press Look again.')
      // A GitHub action only rechecks GitHub. Keep every other row and the list's scroll position.
      setNeeds(previous => only ? [github] : previous?.map(need => need.id === target ? github : need) ?? null)
      return github
    } catch (error) {
      if (checking !== attempt.current) return
      setTrouble(`I could not look: ${reasonOf(error)}`)
      setNeeds(previous => previous?.map(need => need.id === 'gh'
        ? { ...need, found: false, fix: null, problem: 'Could not verify GitHub. Press Look again.' }
        : need) ?? null)
    } finally {
      if (checking === attempt.current) setReading(false)
    }
  }, [only])

  useEffect(() => {
    void read()
  }, [read])

  const failedOn = (need: SetupNeed, error: unknown) => {
    const reason = reasonOf(error)
    setTrouble(reason.startsWith(need.name) ? reason : `${need.name}: ${reason}`)
    setFailed((ids) => withId(ids, need.id))
  }

  /** The program provides a challenge. Its exit is not proof that the account works. */
  const startSignIn = async (need: SetupNeed, name: ProgramSignIn['name']) => {
    const thisAttempt = attempt.current
    const prompt = await runCommand('setup.sign-in-program', { name })
    if (thisAttempt !== attempt.current) {
      void runCommand('setup.sign-in-program-cancel', { name, attempt: prompt.attempt }).catch(() => {})
      return
    }
    active.current = prompt
    setSigningIn({ id: need.id, prompt })
    if (name !== 'gh') finish()

    const lostHost = (error: unknown) => ({ signedIn: false, message: reasonOf(error) })
    const end = await runCommand('setup.sign-in-program-wait', { name, attempt: prompt.attempt }).catch(lostHost)
    if (thisAttempt !== attempt.current) return
    active.current = null

    setSigningIn(null)
    // Signed in with something after it gone wrong: said, with no line to copy, since the sign-in stands.
    if (end.signedIn && end.message) setTrouble(end.message)
    if (!end.signedIn && end.message) failedOn(need, Error(end.message))
  }

  const fix = async (need: SetupNeed) => {
    const how = need.fix
    if (!how || how.kind === 'command' || reading || release.current || active.current) return
    if (how.kind === 'sign-in') return onSignIn?.()

    const current = ++attempt.current
    release.current = () => onBusy?.(false)
    setFixing(need.id)
    setTrouble(null)
    if (failed.has(need.id)) setFailed(ids => new Set([...ids].filter(id => id !== need.id)))
    onBusy?.(true)
    try {
      if (how.kind === 'sign-in-program') {
        await startSignIn(need, how.name)
      } else if (how.kind === 'install-program') {
        const { finished } = await runCommand('setup.install-program', { name: how.name })
        if (current !== attempt.current) return
        if (!finished) setOpened((ids) => withId(ids, need.id))
        if (finished && includesSignIn(need, only)) {
          // The new executable may already have an account. Never start login on an ambiguous check.
          const github = await read('gh')
          if (current !== attempt.current) return
          if (!github || github.found || github.fix?.kind !== 'sign-in-program' || github.fix.name !== 'gh') return finish()
          await startSignIn(github, 'gh')
        }
      } else {
        await install(how)
      }
    } catch (error) {
      if (current !== attempt.current) return
      failedOn(need, error)
    } finally {
      if (current === attempt.current && need.id !== 'gh') finish()
    }
    // Hex reports through the live connection. GitHub stays busy through its final account check.
    if (current !== attempt.current || need.id === 'hex') return
    await read(need.id === 'gh' ? 'gh' : undefined)
    if (current === attempt.current && need.id === 'gh') finish()
  }

  const paste = (code: string) => {
    const prompt = signingIn?.prompt
    if (!prompt || active.current !== prompt) return
    setTrouble(null)
    void runCommand('setup.sign-in-program-code', { name: prompt.name, attempt: prompt.attempt, code }).catch((error: unknown) => {
      if (active.current === prompt) setTrouble(reasonOf(error))
    })
  }
  const cancel = async () => {
    const prompt = signingIn?.prompt
    if (!prompt || active.current !== prompt) return
    try {
      await runCommand('setup.sign-in-program-cancel', { name: prompt.name, attempt: prompt.attempt })
      if (active.current !== prompt) return
      const cancelled = ++attempt.current
      active.current = null
      setSigningIn(null)
      await read(prompt.name === 'gh' ? 'gh' : undefined)
      if (cancelled === attempt.current) finish()
    } catch (error) {
      if (active.current === prompt) setTrouble(reasonOf(error))
    }
  }

  const lookAgain = () => {
    setRevision(value => value + 1)
    setTrouble(null)
    setFailed(new Set())
    void read()
  }

  return (
    <NeedsView
      review={review}
      onboarding={onboarding}
      only={only}
      needs={needs}
      reading={reading}
      fixing={fixing}
      trouble={trouble}
      failed={failed}
      opened={opened}
      signingIn={signingIn}
      onFix={(need) => void fix(need)}
      onPaste={paste}
      onCancel={() => void cancel()}
      onLookAgain={lookAgain}
      permissions={!only && inMacWindow() && <MacPermissions
        revision={revision}
        disabled={reading || fixing !== null || signingIn !== null}
        onBusy={busy => {
          if (!busy) return finish()
          release.current = () => onBusy?.(false)
          setFixing('permissions')
          onBusy?.(true)
        }}
      />}
      listClassName={listClassName}
    >
      {children}
    </NeedsView>
  )
}

interface NeedsViewProps extends Pick<NeedsReviewProps, 'children' | 'listClassName' | 'onboarding' | 'only'> {
  review?: React.Ref<HTMLDivElement>
  permissions?: ReactNode
  /** Null until the first read answers. */
  needs: SetupNeed[] | null
  reading: boolean
  /** The need whose press is running. */
  fixing: string | null
  trouble: string | null
  failed?: ReadonlySet<string>
  opened?: ReadonlySet<string>
  signingIn?: SigningIn | null
  onFix: (need: SetupNeed) => void
  onPaste?: (code: string) => void
  onCancel?: () => void
  onLookAgain: () => void
}

const NONE: ReadonlySet<string> = new Set()

/** The review as it stands, with nothing of its own to keep. */
export function NeedsView({ review, permissions, onboarding, only, needs, reading, fixing, trouble, failed = NONE, opened = NONE, signingIn = null, onFix, onPaste = () => {}, onCancel = () => {}, onLookAgain, children, listClassName }: NeedsViewProps) {
  // Keep the optional choice in sight next to Go on, even when the list of developer tools scrolls.
  const optionalHex = onboarding ? needs?.find(need => need.id === 'hex') : undefined
  const row = (need: SetupNeed) => reading && need.id === 'gh' ? (
    <li key={need.id} className="flex min-h-[58px] items-center gap-3 px-2 text-[13px] text-muted-foreground">
      <LoaderCircle className="tale-spin size-4" aria-hidden="true" />
      <span role="status">Checking GitHub…</span>
    </li>
  ) : (
    <NeedRow
      key={need.id}
      need={need}
      focused={Boolean(only) || (need.id === 'gh' && signingIn?.id === 'gh')}
      connectAfterInstall={includesSignIn(need, only)}
      fixing={fixing === need.id}
      waiting={reading || signingIn !== null || (fixing !== null && fixing !== need.id)}
      failed={failed.has(need.id)}
      opened={opened.has(need.id)}
      signingIn={signingIn?.id === need.id && !need.found ? signingIn.prompt : null}
      onFix={onFix}
      onPaste={onPaste}
      onCancel={onCancel}
    />
  )
  return (
    <div ref={review} data-setup-mac-review="" className="flex min-h-0 min-w-0 flex-col gap-3">
      <div className={cn('scroll-quiet flex min-h-0 flex-col gap-2 overflow-y-auto', listClassName)}>
        {permissions}
        {needs ? SETUP_NEED_GROUPS.map((group) => {
          const inGroup = needs.filter((need) => need.group === group && need !== optionalHex)
          if (!inGroup.length) return null
          return (
            <section key={group} aria-label={GROUP_NAMES[group]}>
              {!only && <h3 className="eyebrow px-2 pb-0.5">{GROUP_NAMES[group]}</h3>}
              <ul>{inGroup.map(row)}</ul>
            </section>
          )
        }) : (
          <p role="status" className="px-2 text-[13px] text-muted-foreground">{reading ? (only ? 'Checking GitHub…' : 'Looking at this Mac.') : 'Nothing to show yet.'}</p>
        )}
      </div>

      {optionalHex && (
        <ul aria-label="Optional dictation" className="shrink-0 border-t border-border pt-1">
          {row(optionalHex)}
        </ul>
      )}
      {trouble && (
        <p role="alert" className="scroll-quiet max-h-24 shrink-0 overflow-y-auto px-2 text-[12.5px] leading-snug break-words whitespace-pre-wrap text-destructive select-text">
          {trouble}
        </p>
      )}
      <div data-setup-options={onboarding && !signingIn ? 'needs' : undefined} className="flex shrink-0 items-center justify-end gap-2">
        <Button variant="outline" size="lg" className="px-3.5" data-setup-mac-control="look-again" disabled={reading || fixing !== null || signingIn !== null} onClick={onLookAgain}>
          {reading ? 'Looking' : 'Look again'}
        </Button>
        {children}
      </div>
    </div>
  )
}
