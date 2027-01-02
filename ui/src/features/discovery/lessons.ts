import { keyLabel } from '@/lib/platform.ts'
import { KEY_LIST, type KeyEntry } from '../../app/key-list.ts'

const binding = (action: string) => {
  const entry = KEY_LIST.find(key => key.does === action)
  return entry ? ` (${entry.keys}, ${entry.where})` : ''
}

/** Composer copy, in the order of the approved design sheet. Display priority comes from the occasion. */
export const featureLessons = {
  'report-reply': { title: "A report raises a question", text: "Use the report’s Discuss button to ask “Which step took the longest?” The report goes with your question; you don’t have to paste it." },
  'discuss': { title: "Before a decision", text: "Want to know what a merge would ship? Choose Discuss. You can talk it through without approving the change." },
  'own-answer': { title: "None of the offered answers fit", text: "Write the answer you mean. “Only on staging” tells Hobkin something that neither Yes nor No would." },
  'redraw': { title: "A diagram needs another pass", text: "Ask “Move the cache behind the API on this drawing.” Keeping the rest in place makes the change easier to see." },
  'canvas-return': { title: "Back from another screen", text: "Your drawing is still open. Choose its title in the menu to return to it, even if you’ve visited Work in between." },
  'canvas-preview': { title: "A page is ready to try", text: "Ask Hobkin to show the local page on the canvas. You can try the checkout flow beside the conversation before deciding whether to ship it." },
  'durable': { title: "An investigation needs its own place", text: `Start a durable agent${binding('New durable agent')} to give the investigation its own Hobkin. Close the window tonight; the conversation will still be there tomorrow.` },
  'helpers': { title: "A team is investigating in parallel", text: "Open a helper’s activity to inspect its part of the job. If it investigated the database, you can see the query without interrupting the lead." },
  'agent-wake': { title: "Waiting on CI", text: "Ask the agent to come back when the checks finish. Its wake condition tells you what it’s waiting for, without another “still running” message." },
  'widgets': { title: "Choosing what belongs on Home", text: "Try “Put free disk space on Home and check it hourly.” You get a number to glance at instead of a report to open." },
  'refresh-widget': { title: "Checking a widget after a change", text: "Need a fresh reading from this widget? Use Refresh. Its usual schedule stays the same." },
  'integrations': { title: "Exploring custom integrations", text: `Open Integrations${binding('Integrations')} and start a Linear integration with one question: “Which of my issues are blocked?” That gives Hobkin a smaller, clearer thing to build than “connect Linear.”` },
  'memory': { title: "A preference is out of date", text: "Correct the original entry in Memory. The next conversation gets the correction without you having to explain it again." },
  'expiry': { title: "A fact has a shelf life", text: "Working from another city for a week? Give that memory an end date so future agents don’t treat the trip as a move." },
  'directions': { title: "A standing rule needs a home", text: "“Our staging host is called Birch” is a memory. “Ask before deploying to Birch” belongs in Directions, where it’s a rule." },
  'non-code': { title: "Choosing a project kind", text: "A book launch can be a Work project. Give it a folder and a goal; the deliverable can be a launch checklist rather than a pull request." },
  'plan': { title: "An idea isn’t ready for tasks", text: "Use Plan it on the project goal. You can question the plan in its own conversation before agreeing to the work." },
  'world': { title: "Work has spread across projects", text: "In Work › World, each island is a project. Pick the island where the agents are gathered to follow their work; the land rises as changes merge." },
  'story': { title: "Starting a review", text: "Follow one promise through the story: what the change should do, which test checks it, and where it’s implemented. No need to read the files alphabetically." },
  'origin': { title: "A helper changed deep in the code", text: "Follow its origin back to the request, job or command that calls it. That tells you who would notice if this change were wrong." },
  'try-it': { title: "Trying a candidate locally", text: "Use ⋯ → Try it on the finished change. Start with its checkout instructions so you test the proposed revision rather than yesterday’s branch." },
  'grades': { title: "The overall grade looks good", text: "Read the evidence beside the lowest of the five grades. A strong overall score can hide the one issue that matters for this release." },
  'stack': { title: "One change has two independent jobs", text: `A mechanical rename and a behavior change can be easier to review separately. Look for Make it a stack on the finished change${binding('Put the keyboard on Make it a stack; Enter starts the agent')}.` },
  'review-pass': { title: "A long review list", text: "An ordered review pass keeps your place and opens the next change after your verdict. You still decide each one separately." },
  'counterexample': { title: "A model check has a counterexample", text: "Step through the state graph to the first transition that breaks the rule. The variable that changed there is a better starting point than the last red state." },
  'benchmark': { title: "Choosing an experiment goal", text: "Give Autoresearch a benchmark it can repeat. “Reduce the time to open this fixture” gives it a way to judge a change that “make it faster” doesn’t." },
  'compare-runs': { title: "An experiment has one striking result", text: "Compare that fast run with the baseline and the neighboring runs. One lucky measurement can look like an improvement." },
  'loaded-skills': { title: "A specialist agent finished", text: "Open its loaded skills line to see which guide it actually consulted. Having a skill installed doesn’t mean this agent used it." },
  'tiers': { title: "Choosing a model for future work", text: "Change the model behind a tier when you want later agents on that tier to use it. The conversation already on screen keeps its model." },
  'catch-up': { title: "Returning after time away", text: "Use Catch me up for the thread across reports. Then open the original report for the finding you want to question." },
} as const

export type ShortcutLesson = `shortcut:${string}`
export const shortcutLesson = (entry: KeyEntry): ShortcutLesson => `shortcut:${entry.keys}:${entry.does}:${entry.where}`

const shortcutLessons = Object.fromEntries(KEY_LIST.map(entry => [shortcutLesson(entry), {
  title: entry.does,
  text: `${keyLabel(entry.keys)} — ${entry.does}. Where it works: ${entry.keys === '⌘L' ? 'outside dialogs and menus, to focus the main message box' : entry.where}.`,
}])) as Record<ShortcutLesson, { title: string; text: string }>

export const lessons: typeof featureLessons & typeof shortcutLessons = { ...featureLessons, ...shortcutLessons }
export type Lesson = keyof typeof lessons
export const isLesson = (id: unknown): id is Lesson => typeof id === 'string' && Object.hasOwn(lessons, id)
