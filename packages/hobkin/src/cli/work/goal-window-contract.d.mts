export type GoalWindowDestination = {screen:'project';project:string;goal:string;planner?:true};
export type OpenGoalWindowAction = {kind:'open-goal-window'} & GoalWindowDestination;
export type GoalWindowReceipt = {screen:'project';project:string;goal:string;planner?:string};
export function isUiDriveGoalWindowAction(value:unknown): value is OpenGoalWindowAction;
export function isGoalWindowReceipt(value:unknown): value is GoalWindowReceipt;
export function matchesGoalWindowReceipt(action:unknown,receipt:unknown): receipt is GoalWindowReceipt;
export function parseOpenGoalArgs(args:readonly string[]): {action:OpenGoalWindowAction;json:boolean};
