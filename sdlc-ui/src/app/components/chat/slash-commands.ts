import type { LucideIcon } from "lucide-react";
import {
  Bell,
  CircleCheck,
  CircleStop,
  Cpu,
  FileSearch,
  FolderKanban,
  FolderPlus,
  GitPullRequest,
  Lightbulb,
  ListChecks,
  Plug,
  SquarePen,
  Target,
  Ticket,
  Workflow,
  Wrench,
  Activity,
} from "lucide-react";

export type SlashAction = "new" | "model" | "tools" | "project";

export interface SlashCommand {
  name: string;
  description: string;
  icon: LucideIcon;
  group: "Fix" | "Workspace" | "Chat";
  arg?: { name: string; required: boolean };
  /** Builds the message sent to the agent. */
  prompt?: (arg: string) => string;
  /** Handled in the browser instead of being sent. */
  action?: SlashAction;
}

export const SLASH_COMMANDS: SlashCommand[] = [
  { name: "fix", description: "Start a bug fix, feature or enhancement from a request or ticket", icon: Wrench, group: "Fix", arg: { name: "request or ticket", required: false }, prompt: (work) => (work ? `Implement this request or ticket: ${work}. If it is a ticket ID, read it first; otherwise treat it as my direct request. Use the focused project.` : "What bug, feature or enhancement should I work on? A ticket is optional.") },
  { name: "plan", description: "Propose a plan for a request or ticket without starting work", icon: Lightbulb, group: "Fix", arg: { name: "request or ticket", required: false }, prompt: (work) => `Propose a plan for ${work ? `this request or ticket: ${work}` : "my request"}: the files to change, approach, tests and risks. A ticket is optional. Don't start work until I confirm.` },
  { name: "explain", description: "Explain a ticket and its likely root cause", icon: FileSearch, group: "Fix", arg: { name: "ticket", required: true }, prompt: (ticket) => `Explain ticket ${ticket}: what is going wrong, the likely root cause and where in the code to look. Don't start a fix.` },
  { name: "ticket", description: "Summarise a ticket and its acceptance criteria", icon: Ticket, group: "Fix", arg: { name: "ticket", required: true }, prompt: (ticket) => `Read ticket ${ticket} and summarise it, including the acceptance criteria.` },
  { name: "status", description: "Check a fix run's progress", icon: Activity, group: "Fix", arg: { name: "ticket or run", required: false }, prompt: (target) => (target ? `What's the status of the fix for ${target}?` : "What's the status of my latest fix run?") },
  { name: "pr", description: "Raise the pull request for a tested fix", icon: GitPullRequest, group: "Fix", arg: { name: "ticket", required: false }, prompt: (ticket) => (ticket ? `I've tested the fix for ${ticket}. Raise the pull request.` : "I've tested the fix in this conversation. Raise the pull request.") },
  { name: "cancel", description: "Cancel the running fix", icon: CircleStop, group: "Fix", prompt: () => "Cancel the fix that is running in this conversation." },
  { name: "runs", description: "List my recent fix runs", icon: Workflow, group: "Workspace", prompt: () => "List my recent fix runs with their status." },
  { name: "ready", description: "Which fixes are ready to test", icon: CircleCheck, group: "Workspace", prompt: () => "Which of my fix runs are ready to test? Include the branch for each." },
  { name: "projects", description: "List the projects in this workspace", icon: FolderKanban, group: "Workspace", prompt: () => "List the projects in my workspace with their base branch and ticket system." },
  { name: "onboard", description: "Connect a new repository", icon: FolderPlus, group: "Workspace", prompt: () => "Help me onboard a new repository." },
  { name: "connect", description: "Connect GitHub, Azure DevOps or Atlassian", icon: Plug, group: "Workspace", arg: { name: "github | azure_devops | atlassian", required: false }, prompt: (account) => (account ? `Connect my ${account} account.` : "Which of my accounts are connected, and what should I connect next?") },
  { name: "notify", description: "Set up Slack, Teams or email updates", icon: Bell, group: "Workspace", prompt: () => "Show my notification channels and help me add one." },
  { name: "checks", description: "Show the checks a project runs", icon: ListChecks, group: "Workspace", arg: { name: "project", required: false }, prompt: (project) => `Show the detected toolchain and the install, build, lint and test commands for ${project || "the project in focus"}.` },
  { name: "new", description: "Start a new conversation", icon: SquarePen, group: "Chat", action: "new" },
  { name: "model", description: "Choose the model", icon: Cpu, group: "Chat", action: "model" },
  { name: "tools", description: "Choose which tools the agent can use", icon: Plug, group: "Chat", action: "tools" },
  { name: "project", description: "Focus the conversation on a project", icon: Target, group: "Chat", action: "project" },
];

export function findCommand(name: string): SlashCommand | undefined {
  return SLASH_COMMANDS.find((command) => command.name === name.toLowerCase());
}

/** Commands matching what follows "/" while the user is still typing the command name. */
export function matchCommands(query: string): SlashCommand[] {
  const needle = query.toLowerCase();
  const starts = SLASH_COMMANDS.filter((command) => command.name.startsWith(needle));
  const contains = SLASH_COMMANDS.filter((command) => !starts.includes(command) && (command.name.includes(needle) || command.description.toLowerCase().includes(needle)));
  return [...starts, ...contains];
}

export type ParsedInput =
  | { kind: "text"; text: string }
  | { kind: "prompt"; command: SlashCommand; text: string }
  | { kind: "action"; command: SlashCommand }
  | { kind: "error"; message: string };

export function parseInput(raw: string): ParsedInput {
  const text = raw.trim();
  const match = /^\/([a-z-]+)(?:\s+([\s\S]*))?$/i.exec(text);
  if (!match) return { kind: "text", text };
  const command = findCommand(match[1]);
  if (!command) return { kind: "error", message: `Unknown command /${match[1]}. Type / to see what's available.` };
  const arg = (match[2] ?? "").trim();
  if (command.action) return { kind: "action", command };
  if (command.arg?.required && !arg) return { kind: "error", message: `/${command.name} needs a ${command.arg.name}, for example /${command.name} PAY-7325.` };
  return { kind: "prompt", command, text: command.prompt!(arg) };
}
