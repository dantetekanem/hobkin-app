import { keyLabel } from '@/lib/platform.ts'
import { SETTINGS_SECTION_LABELS, type SettingsSection } from '#shared/protocol/ui-drive-settings.ts'

export type SettingsCategoryId =
  | 'appearance'
  | 'models'
  | 'agents'
  | 'personalization'
  | 'reports'
  | 'interface'
  | 'audio'
  | 'system'
  | 'experimental'

export type SettingsCategoryIcon =
  | 'palette'
  | 'cpu'
  | 'bot'
  | 'sparkles'
  | 'file-text'
  | 'message-square'
  | 'audio-lines'
  | 'shield'
  | 'flask-conical'

export interface SettingsCategory {
  readonly id: SettingsCategoryId
  readonly label: string
  readonly subtitle: string
  readonly icon: SettingsCategoryIcon
}

export interface SettingsSubBlock {
  readonly id: string
  readonly label: string
  readonly summary: string
  readonly keywords: readonly string[]
  /** Optional `data-settings-subblock` or `section[aria-label]` value to scroll to. */
  readonly anchor?: string
  /** Whether matching this sub-block should auto-expand a collapsed disclosure. */
  readonly autoExpand?: 'tool-colors' | 'subscriptions'
}

export type SettingsBlockId =
  | 'day-and-night'
  | 'type'
  | 'background-opacity'
  | 'pet'
  | 'movement'
  | 'system-monitor'
  | 'models'
  | 'subscriptions'
  | 'agent-providers'
  | 'daily-budget'
  | 'agents-at-once'
  | 'external-compute'
  | 'browser'
  | 'integrations'
  | 'personalization'
  | 'dreaming'
  | 'reviews'
  | 'short-reports'
  | 'catch-up'
  | 'message-rendering'
  | 'open-by-default'
  | 'working-verbs'
  | 'keys'
  | 'sound'
  | 'voice-mode'
  | 'what-leaves'
  | 'backup'
  | 'setup'
  | 'conference-room'

export interface SettingsBlockMeta {
  readonly id: SettingsBlockId
  readonly category: SettingsCategoryId
  /** Exact `section[aria-label]` used by the block and CLI/ui-drive deep-links. */
  readonly label: string
  /** Matching `SettingsSection` keys from `#shared/protocol/ui-drive-settings.ts`. */
  readonly sectionKeys: readonly SettingsSection[]
  readonly summary: string
  readonly keywords: readonly string[]
  readonly subBlocks?: readonly SettingsSubBlock[]
}

export const SETTINGS_CATEGORIES: readonly SettingsCategory[] = [
  { id: 'appearance', label: 'Appearance', subtitle: 'Theme, type, opacity, pet, and motion', icon: 'palette' },
  { id: 'models', label: 'Models & Providers', subtitle: 'Tiers, subscriptions, harnesses, and daily budget', icon: 'cpu' },
  { id: 'agents', label: 'Agents & Tools', subtitle: 'Concurrency, remote compute, browser, and integrations', icon: 'bot' },
  { id: 'personalization', label: 'Personalization', subtitle: 'Directions, memory, and nightly dreaming', icon: 'sparkles' },
  { id: 'reports', label: 'Reports & Reviews', subtitle: 'Code reviews, short briefs, and catch-ups', icon: 'file-text' },
  { id: 'interface', label: 'Chat & Interface', subtitle: 'Streaming, activity blocks, verbs, and shortcuts', icon: 'message-square' },
  { id: 'audio', label: 'Audio & Voice', subtitle: 'Sounds, quiet hours, Gemini Live, remote voice, and dictation', icon: 'audio-lines' },
  { id: 'system', label: 'Privacy & System', subtitle: 'Permissions, backups, setup, and diagnostics', icon: 'shield' },
  { id: 'experimental', label: 'Experimental', subtitle: 'Try features that are still in development', icon: 'flask-conical' },
]

export const SETTINGS_BLOCKS: readonly SettingsBlockMeta[] = [
  // 1. Appearance
  {
    id: 'day-and-night',
    category: 'appearance',
    label: 'Day and night',
    sectionKeys: ['appearance'],
    summary: 'Light, dark, system, northern lights, or custom themes and tool activity colors.',
    keywords: ['theme', 'dark', 'light', 'northern lights', 'aurora', 'appearance', 'palette', 'colors', 'custom theme', 'follow the mac'],
    subBlocks: [
      {
        id: 'tool-colors',
        label: 'Tool name colors',
        summary: 'Override how bash, read, edit, and other tool names appear in activity.',
        keywords: ['tool color', 'tool colors', 'verb color', 'activity color', 'bash', 'read', 'edit', 'write', 'grep'],
        anchor: 'tool-colors',
        autoExpand: 'tool-colors',
      },
    ],
  },
  {
    id: 'type',
    category: 'appearance',
    label: 'Type',
    sectionKeys: ['type'],
    summary: 'Reading font face and font size across conversations and reports.',
    keywords: ['font', 'typeface', 'text face', 'font size', 'small', 'large', 'space grotesk', 'inter', 'geist', 'dm sans', 'figtree', 'typography'],
  },
  {
    id: 'background-opacity',
    category: 'appearance',
    label: 'Background opacity',
    sectionKeys: ['background-opacity'],
    summary: 'Window surface transparency while keeping text and icons solid.',
    keywords: ['transparency', 'translucent', 'glass', 'opacity', 'background', 'solid', 'window'],
  },
  {
    id: 'pet',
    category: 'appearance',
    label: 'Pet',
    sectionKeys: ['pet'],
    summary: 'Choose Hobkin’s character or ask Hobkin to design a custom pet.',
    keywords: ['avatar', 'character', 'mascot', 'custom pet', 'mood', 'appearance'],
  },
  {
    id: 'movement',
    category: 'appearance',
    label: 'Movement',
    sectionKeys: ['movement'],
    summary: 'Animation intensity and idle rest timeout.',
    keywords: ['motion', 'animation', 'reduce motion', 'still', 'lively', 'idle', 'battery', 'power'],
  },

  {
    id: 'system-monitor',
    category: 'appearance',
    label: 'System monitor',
    sectionKeys: ['system-monitor'],
    summary: 'Show this Mac’s readings in the top-right corner.',
    keywords: ['cpu', 'memory', 'ram', 'disk', 'free space', 'storage', 'temperature', 'system monitor'],
  },

  // 2. Models & Providers
  {
    id: 'models',
    category: 'models',
    label: 'Models',
    sectionKeys: ['models'],
    summary: 'Lead chat model and fast, mid, high, and max tiers.',
    keywords: ['tiers', 'fast', 'mid', 'high', 'max', 'lead', 'change models', 'update models', 'catalog', 'reasoning', 'effort', 'pi'],
  },
  {
    id: 'subscriptions',
    category: 'models',
    label: 'Subscriptions',
    sectionKeys: ['subscriptions'],
    summary: 'Connected Pi accounts, API keys, Claude Code, and Antigravity quotas.',
    keywords: ['accounts', 'connected', 'plan', 'quota', 'openai', 'chatgpt', 'anthropic', 'google', 'api key', 'sign in', 'login'],
    subBlocks: [
      {
        id: 'subscriptions-details',
        label: 'Connected accounts & quotas',
        summary: 'Inspect connected providers, plans, and remaining usage limits.',
        keywords: ['quota', 'remaining', 'plan', 'openai', 'chatgpt', 'anthropic', 'google ai ultra', 'api key'],
        autoExpand: 'subscriptions',
      },
    ],
  },
  {
    id: 'agent-providers',
    category: 'models',
    label: 'Agent providers',
    sectionKeys: ['providers', 'provider-claude-code', 'provider-antigravity'],
    summary: 'Run work, delegated jobs, and routines on Claude Code or Antigravity while chat stays on Pi.',
    keywords: ['harness', 'pi', 'claude code', 'antigravity', 'agy', 'worker agents', 'sandbox', 'permissions', 'opus', 'sonnet', 'haiku', 'gemini'],
    subBlocks: [
      {
        id: 'claude-code',
        label: 'Claude Code',
        summary: 'Route work, delegated jobs, or routines to Claude Code with model, effort, and permissions.',
        keywords: ['claude', 'claude code', 'anthropic', 'opus', 'sonnet', 'haiku', 'fable', 'permissions'],
        anchor: 'Claude Code',
      },
      {
        id: 'antigravity',
        label: 'Antigravity',
        summary: 'Route work, delegated jobs, or routines to Antigravity CLI with model, effort, permissions, and OS sandbox.',
        keywords: ['antigravity', 'agy', 'google', 'gemini', 'neon', 'carbon', 'helium', 'hydrogen', 'sandbox', 'os sandbox'],
        anchor: 'Antigravity',
      },
    ],
  },
  {
    id: 'daily-budget',
    category: 'models',
    label: 'Daily budget',
    sectionKeys: ['budget'],
    summary: 'Daily token cap and live spend progress for Work mode.',
    keywords: ['tokens', 'cost', 'limit', 'spend', 'cap', 'budget', 'usage'],
  },

  // 3. Agents & Tools
  {
    id: 'agents-at-once',
    category: 'agents',
    label: 'Agents at once',
    sectionKeys: ['agents'],
    summary: 'How many Work agents can run in parallel on this Mac.',
    keywords: ['parallel', 'concurrency', 'how many', 'slots', 'workers', 'agents'],
  },
  {
    id: 'external-compute',
    category: 'agents',
    label: 'External compute',
    sectionKeys: ['compute', 'external-compute'],
    summary: 'Pair SSH machines to run remote agent workers and manage waiting lines.',
    keywords: ['machines', 'compute pool', 'ssh', 'remote', 'worker', 'mac', 'server', 'lab', 'queue', 'waiting line'],
  },
  {
    id: 'browser',
    category: 'agents',
    label: 'Browser',
    sectionKeys: ['browser'],
    summary: 'Opt in to Hobkin’s native Canvas browser for agent browsing and sign-ins.',
    keywords: ['native browser', 'canvas browser', 'web', 'chrome', 'automation', 'browsing'],
  },
  {
    id: 'integrations',
    category: 'agents',
    label: 'Integrations',
    sectionKeys: ['integrations'],
    summary: `Open Integrations (${keyLabel('⌘I')}), Skills, and Pi extensions.`,
    keywords: ['github', 'mcp', 'skills', 'extensions', 'pi extensions', 'plugins', 'tools', 'servers'],
  },

  // 4. Personalization
  {
    id: 'personalization',
    category: 'personalization',
    label: 'Personalization',
    sectionKeys: ['personalization'],
    summary: 'Standing directions (AGENTS.md) and what Hobkin remembers across agents.',
    keywords: ['directions', 'agents.md', 'instructions', 'system prompt', 'memory', 'remember', 'forget', 'facts'],
    subBlocks: [
      {
        id: 'directions',
        label: 'Directions (AGENTS.md)',
        summary: 'Edit standing instructions loaded into every agent.',
        keywords: ['agents.md', 'directions', 'instructions', 'rules', 'prompt'],
      },
      {
        id: 'memory',
        label: 'Memory',
        summary: 'Review, edit, or forget facts Hobkin keeps about you.',
        keywords: ['memory', 'memories', 'remember', 'forget', 'facts'],
      },
    ],
  },
  {
    id: 'dreaming',
    category: 'personalization',
    label: 'Dreaming',
    sectionKeys: ['dream'],
    summary: 'Consolidate reports, telemetry, and memories on a schedule or on demand.',
    keywords: ['dream', 'nightly', 'micro-dream', 'deep dream', 'recalibration', 'morning', 'consolidation', 'history', 'backfill', 'rebuild'],
  },

  // 5. Reports & Reviews
  {
    id: 'reviews',
    category: 'reports',
    label: 'Reviews',
    sectionKeys: ['review'],
    summary: 'Open reviews in Graph or Code, set graph flow, and pick Reviewer & Quick tiers.',
    keywords: ['review behavior', 'code review', 'diff', 'graph', 'code view', 'left to right', 'top to bottom', 'reviewer', 'quick', 'pr'],
  },
  {
    id: 'short-reports',
    category: 'reports',
    label: 'Short reports',
    sectionKeys: ['short-reports'],
    summary: 'Show a 30-second brief at the top of longer reports.',
    keywords: ['brief', 'summaries', 'short version', 'tldr', 'concise'],
  },
  {
    id: 'catch-up',
    category: 'reports',
    label: 'Catch-up',
    sectionKeys: ['catch-up'],
    summary: 'Schedule daily report digests or automatic catch-ups when reports pile up.',
    keywords: ['digest', 'daily catch-up', 'unread', 'pile up', 'schedule', 'summary', 'reports'],
  },

  // 6. Chat & Interface
  {
    id: 'message-rendering',
    category: 'interface',
    label: 'Message rendering',
    sectionKeys: ['messages'],
    summary: 'Stream prose naturally as it writes or show complete blocks at once.',
    keywords: ['reveal', 'streaming', 'natural', 'blocks', 'chat messages', 'render'],
  },
  {
    id: 'open-by-default',
    category: 'interface',
    label: 'Open by default',
    sectionKeys: ['open-by-default'],
    summary: 'Choose which tool activity blocks arrive expanded (diffs, commands, reads).',
    keywords: ['expand', 'collapse', 'tool block', 'code changes', 'commands', 'reads', 'searches', 'diff'],
  },
  {
    id: 'working-verbs',
    category: 'interface',
    label: 'Working verbs',
    sectionKeys: ['working-verbs'],
    summary: 'Customize the status verbs shown while an agent thinks, runs commands, or works.',
    keywords: ['verbs', 'thinking', 'running', 'working', 'status line', 'talk box'],
  },
  {
    id: 'keys',
    category: 'interface',
    label: 'Keys',
    sectionKeys: ['keyboard'],
    summary: 'Browse every keyboard shortcut across Hobkin.',
    keywords: ['keyboard', 'shortcuts', 'hotkeys', 'keybindings', 'keymap', 'all shortcuts'],
  },

  // 7. Audio & Voice
  {
    id: 'sound',
    category: 'audio',
    label: 'Sound',
    sectionKeys: ['sound'],
    summary: 'Notification chimes, lively reactions, preview sound, and quiet hours.',
    keywords: ['audio', 'chime', 'mute', 'quiet hours', 'dnd', 'do not disturb', 'volume', 'preview sound', 'basic', 'lively'],
    subBlocks: [
      {
        id: 'quiet-hours',
        label: 'Quiet hours',
        summary: 'Automatically mute chimes and reactions during a local time window.',
        keywords: ['quiet hours', 'dnd', 'do not disturb', 'mute', 'night', 'sleep', 'schedule'],
      },
    ],
  },
  {
    id: 'voice-mode',
    category: 'audio',
    label: 'Voice mode',
    sectionKeys: ['voice'],
    summary: 'Hex dictation, Gemini Live voice, 1Password key, remote iPhone voice, screen capture, and persona.',
    keywords: ['microphone', 'mic', 'voice', 'gemini', 'gemini live', 'dictation', 'hex', 'speak', 'talk', '1password', 'op://', 'iphone', 'qr', 'relay', 'face id', 'tars', 'personality', 'transcript', 'screenshot', 'fps'],
    subBlocks: [
      {
        id: 'hex-dictation',
        label: 'Hex dictation',
        summary: 'Install Hex for optional local dictation on this Mac.',
        keywords: ['hex', 'install hex', 'dictation', 'dictate', 'speech to text'],
        anchor: 'hex-dictation',
      },
      {
        id: 'voice-credentials',
        label: 'Gemini key & 1Password',
        summary: 'Configure Gemini API key or Touch ID 1Password reference.',
        keywords: ['gemini api key', 'api key', '1password', 'op://', 'touch id', 'ai studio', 'zshrc'],
        anchor: 'voice-credentials',
      },
      {
        id: 'voice-brain-persona',
        label: 'Brain, voice & personality',
        summary: 'Companion thinking depth, voice persona, and custom personality prompt.',
        keywords: ['companion brain', 'voice persona', 'tars', 'jarvis', 'personality', 'tone', 'humor', 'accent'],
        anchor: 'voice-brain-persona',
      },
      {
        id: 'remote-voice',
        label: 'Remote voice access',
        summary: 'Register this Mac and pair an iPhone over encrypted relay with QR + SAS check.',
        keywords: ['remote voice', 'iphone', 'phone', 'qr', 'pair', 'pairing', 'relay', 'face id', 'revoke', 'kill remote'],
        anchor: 'Remote voice access',
      },
      {
        id: 'dictation-capture',
        label: 'Dictation screen capture',
        summary: 'Mouse-tracked screenshot rate (fps) and auto-cleanup window for ⇧⌃⌘V dictation.',
        keywords: ['dictation', 'screen capture', 'screenshot', 'fps', 'auto-cleanup', 'cleanup', 'webp'],
        anchor: 'dictation-capture',
      },
      {
        id: 'voice-transcripts',
        label: 'Session transcripts',
        summary: 'Save redacted owner-only voice session logs locally.',
        keywords: ['transcript', 'transcripts', 'voice-sessions', 'logs'],
        anchor: 'voice-transcripts',
      },
    ],
  },

  // 8. Privacy & System
  {
    id: 'what-leaves',
    category: 'system',
    label: 'What leaves this Mac',
    sectionKeys: ['privacy'],
    summary: 'Choose whether to share telemetry with Hobkin’s developers. Feedback reports need separate approval.',
    keywords: ['privacy', 'telemetry', 'analytics', 'usage events', 'feedback', 'upload', 'data', 'opt out'],
  },
  {
    id: 'backup',
    category: 'system',
    label: 'Backup',
    sectionKeys: ['backup'],
    summary: 'Automatic hourly or daily local zip backups and point-in-time restore.',
    keywords: ['backups', 'zip', 'restore', 'rollback', 'hourly', 'daily', 'snapshot', 'export'],
  },
  {
    id: 'setup',
    category: 'system',
    label: 'Setup',
    sectionKeys: [],
    summary: 'Take the guided tour, check what Hobkin needs on this Mac, or run setup again.',
    keywords: ['first run', 'walkthrough', 'tour', 'onboarding', 'check this mac', 'set up again', 'notifications', 'nerd stats', 'about', 'version', 'diagnostics'],
  },

  // 9. Experimental
  {
    id: 'conference-room',
    category: 'experimental',
    label: 'Conference Room',
    sectionKeys: [],
    summary: 'Let existing agents debate proposals read-only and tune strong-opinions, counter-proposals, and voting rules.',
    keywords: ['conference', 'agent discussion', 'read-only', 'opt in', 'experimental feature', 'debate', 'strong opinions', 'disagree and commit', 'adversarial', 'counter-proposals', 'voting', 'facilitator', 'rubber-stamp', 'steering'],
  },
]

const BLOCK_BY_ID = new Map<SettingsBlockId, SettingsBlockMeta>(SETTINGS_BLOCKS.map((block) => [block.id, block]))
const BLOCK_BY_LABEL = new Map<string, SettingsBlockMeta>()
const BLOCK_BY_SECTION = new Map<SettingsSection, SettingsBlockMeta>()

for (const block of SETTINGS_BLOCKS) {
  BLOCK_BY_LABEL.set(block.label, block)
  for (const key of block.sectionKeys) BLOCK_BY_SECTION.set(key, block)
  for (const sub of block.subBlocks ?? []) {
    if (sub.anchor && !BLOCK_BY_LABEL.has(sub.anchor)) BLOCK_BY_LABEL.set(sub.anchor, block)
  }
}

export function blockById(id: SettingsBlockId): SettingsBlockMeta {
  return BLOCK_BY_ID.get(id)!
}

export function blockForSection(section: SettingsSection): SettingsBlockMeta | undefined {
  return BLOCK_BY_SECTION.get(section)
}

export function blockForLabel(label: string): SettingsBlockMeta | undefined {
  return BLOCK_BY_LABEL.get(label)
}

export function categoryForSection(section: SettingsSection): SettingsCategoryId {
  return BLOCK_BY_SECTION.get(section)?.category ?? 'appearance'
}

export function categoryForLabel(label: string): SettingsCategoryId {
  return BLOCK_BY_LABEL.get(label)?.category ?? 'appearance'
}

export function blocksInCategory(category: SettingsCategoryId): readonly SettingsBlockMeta[] {
  return SETTINGS_BLOCKS.filter((block) => block.category === category)
}

/** Curated Spotlight keywords derived from the single Settings registry. */
export function spotlightKeywordsForLabel(label: string): string[] | undefined {
  const block = BLOCK_BY_LABEL.get(label)
  if (!block) return undefined
  const sub = block.subBlocks?.find((entry) => entry.anchor === label || entry.label === label)
  if (sub && label !== block.label) return [...sub.keywords]
  const combined = new Set<string>(block.keywords)
  for (const entry of block.subBlocks ?? []) {
    for (const word of entry.keywords) combined.add(word)
  }
  return [...combined]
}

/** Verify at runtime / in tests that every SETTINGS_SECTION_LABELS key resolves to a registered block. */
export const REGISTERED_SECTION_KEYS: readonly SettingsSection[] = Object.keys(SETTINGS_SECTION_LABELS) as SettingsSection[]
