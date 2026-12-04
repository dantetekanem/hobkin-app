---
{
  "id": "080-project-goals",
  "title": "A project takes goals the user writes, planned with them and built by Work mode",
  "kind": "work",
  "status": "doing",
  "depends": ["011-work", "034-durable-hobkins", "053-work-control-room"],
  "updated": "2026-11-28"
}
---
# A project takes goals the user writes, planned with them and built by Work mode

## Outcome

On a Work project's page, the user writes a goal for that project, such as "let's plan a paid option to monetize the application", and presses Plan it. hobkin starts an agent in the project's folder that studies the project, answers with a plan and its questions, and talks it through with the user on its own page. Once the user agrees, the agent files the plan's tasks as that goal's Work items, and Work mode builds them as it builds any item. The page lists each goal with where it stands (planning, building with how many of its tasks are finished, done, paused), a way to its conversation, and Pause, Resume and Remove.

## Decisions

- The user, 2026-11-28: "i want work mode, when inside a project, to allow me to put custom goals. so for example, I have hobkin-api and I can put an abstract goal "lets plan a paid option to monetize the application", which will make a plan, discuss with me, building tasks and start building the code. this can be tracked or removed or paused as well, so is more than just a command to the agent".
- A goal here belongs to one project Work mode has taken. It is not a goal project (059-new-project), which is a whole folder worked toward the user's words; the code keeps the two apart, and `isGoal` still means that kind of project.
- A project's goals are kept beside its items in hobkin's home, in `work/<slug>/goals.jsonl`, as events that only grow: an id, the user's words, `active`, `paused` or `removed`, the hobkin that plans it, and when.
- The talk is a durable hobkin (034-durable-hobkins): Plan it starts one on the high tier in the project's folder, titled "Goal: " and the words' first line, and its first message is the brief in `host/src/work-goal.md`. It is told the goal, its id and the project. It plans and answers with the plan and its questions, waits for the user, and files the tasks only once the user agrees. It never changes the project's code itself. The goal records which hobkin it is, so the page opens that conversation.
- A task is a Work item that names its goal: `hobkin work item <project>` with `"goal": "<id>"` in its JSON. An item that names a goal its project does not have, or one removed, is refused in words. Each task is then planned, run, reviewed and landed as any item is, with the project's own settings for finished work.
- Where a goal stands is read from its tasks: planning while it has none, building while some are not finished, and done once every task is done or merged. A dropped or declined task does not count toward it. A paused goal reads paused.
- Pause keeps a goal's tasks in the queue, shown paused, and starts none of them. One running finishes. Resume lets them start again.
- Remove takes the goal off the page and out of the plan: its open and stuck tasks are dropped, a task running finishes and is never started again, and finished work, branches and pull requests stay. Its conversation stays too, for the user to read or end from its page.
- `work.goal.add` and `work.goal.change` are the window's commands. hobkin's own agent does not run them.

## Out of scope

- Goals across several projects, and goal templates.
- Its tasks' order beyond Work mode's own, and a goal's own budget of runs or tokens.

## Acceptance

- A1. On a taken project's page, a goal written and planned starts one durable hobkin in the project's folder on the high tier, told the goal's words and id and how to file its tasks, and the page lists the goal as planning, with a way to that conversation.
- A2. An item filed with the goal's id is its task, and the page reads the goal as building with how many of its tasks are finished and running, then done once all are. An item that names an unknown or removed goal is refused.
- A3. A paused goal's tasks wait in the queue as paused and none starts. Resumed, they start again.
- A4. A removed goal leaves the page and the plan: its open and stuck tasks are dropped, and none of its tasks starts again.

## Proof

- A1. `host/test/work-goals.test.ts` › "a goal starts its planning hobkin in the project's folder, told its words and id, and is linked to it"; check: Plan it on a live project's page opens the goal as planning, and its conversation answers with a plan and questions.
- A2. `packages/hobkin/test/cli-work-project-goals.test.mjs` › "tasks filed for a goal count toward it, and an unknown or removed goal takes none"; `ui/test/project-goals.test.ts` › "each goal reads where it stands, with its tasks counted"
- A3. `packages/hobkin/test/cli-work-project-goals.test.mjs` › "a paused goal's tasks wait in the queue, and start again once resumed"
- A4. `packages/hobkin/test/cli-work-project-goals.test.mjs` › "a removed goal drops its open tasks, and none of its tasks starts again"

The bounded passive display portion of A1 and A2 is modeled by `_specs/tla/work/GoalCardDisplay.tla` and its `.cfg`. `ui/test/project-goals.test.ts` compares all 48 bounded observations against the projection, including an unrelated conversation. This does not cover planner creation, task scheduling, persistence, or the live first answer.

The refusal portion of A2 and the permanent-removal guard of A4 are modeled by `_specs/tla/work/GoalRemovalGuard.tla` and its `.cfg`. The CLI test checks that a foreign or removed goal refuses new submissions without writing an item. This is not a proof of the execution queue.

The passive task-count contribution and paused display portion of A2 and A3 are modeled by `_specs/tla/work/GoalCountDisplay.tla` and its `.cfg`. The CLI test compares individual synthetic records and their aggregate, including unrelated and discarded records; no task is executed.

The joint project/goal pause denial portion of A3 is modeled by `_specs/tla/work/GoalPauseGuard.tla` and its `.cfg`. The CLI test checks the three held combinations without executing a task. It does not certify resume or planner execution.

## Steps

- [x] S1 (A2, A3, A4). hobkin's runtime: `work/goals.mjs`, the `goal` of an item, the plan's paused and removed goals, and each project's goals in Work's status. `cli-work-project-goals.test.mjs` 4 of 4, and the plan, queue, commands and goal-project tests 187 of 187, on Node 26.13.1.
- [x] S2 (A1). The host: `work.goal.add` and `work.goal.change`, the brief, and each project's goals in the window's Work state. `work-goals.test.ts` 4 of 4. On a scratch home: Plan it's brief, two tasks filed through `hobkin work item` from the shell with the goal's id, a stray id refused in words, the goal read as building with 2 tasks, its tasks in the queue as `waiting: paused` while paused, and removal dropping both.
- [x] S3 (A1, A2, A3, A4). The window: the project page's Goals, with Plan it, the conversation, Pause, Resume and Remove. `project-goals.test.ts` 2 of 2, `project-page.test.ts` green, `pnpm typecheck` clean.
- [ ] S4 (A1). check: Plan it on a live project's page once the host has restarted onto this code, and the conversation's first answer.
