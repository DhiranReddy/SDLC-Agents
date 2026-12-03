import { conflict } from "../errors.js";
import type { UserRequest } from "../tickets/common.js";

export type PlanStatus = "pending" | "approved" | "rejected" | "superseded";
export type PlanDecision = "approve" | "reject";

export interface PlanInput {
  ticket_id?: string;
  user_request?: UserRequest;
  project_name: string;
  summary: string;
  steps: string[];
  files: string[];
  tests: string[];
  risks: string[];
}

export interface PlanData extends PlanInput {
  status: PlanStatus;
  note?: string | null;
  decided_at?: string;
}

/** Only a pending plan can be decided, and only once. */
export function nextPlanStatus(current: PlanStatus, decision: PlanDecision): PlanStatus {
  if (current !== "pending") {
    throw conflict(current === "superseded" ? "A newer plan replaced this one" : `This plan was already ${current}`);
  }
  return decision === "approve" ? "approved" : "rejected";
}

/** Plain-markdown version of a plan, stored as the message content for search and for the model's history. */
export function planMarkdown(plan: PlanInput): string {
  const list = (title: string, items: string[], numbered = false, code = false) =>
    items.length ? `\n\n**${title}**\n${items.map((item, index) => `${numbered ? `${index + 1}.` : "-"} ${code ? `\`${item}\`` : item}`).join("\n")}` : "";
  const workTitle = plan.user_request?.title ?? plan.ticket_id ?? "user request";
  return `**Proposed plan for ${workTitle}** (${plan.project_name})\n\n${plan.summary}`
    + (plan.user_request ? `\n\n**Request**\n${plan.user_request.description}` : "")
    + list("Steps", plan.steps, true)
    + list("Files", plan.files, false, true)
    + list("Tests", plan.tests)
    + list("Risks", plan.risks);
}
