"use client";

import { useState } from "react";
import type { LucideIcon } from "lucide-react";
import { CircleCheck, Code2, Search, Ticket } from "lucide-react";
import { UiIcon } from "./ui-icon";

const stages = [
  {
    icon: Ticket,
    label: "Issue context",
    state: "Captured",
    title: "Checkout fails after address update",
    body: "Ticket details and acceptance criteria are ready for investigation.",
  },
  {
    icon: Search,
    label: "Investigation",
    state: "Complete",
    title: "Trace the root cause",
    body: "The agent follows the issue through the relevant parts of the repository.",
  },
  {
    icon: Code2,
    label: "Project checks",
    state: "In progress",
    title: "Run the checks that matter",
    body: "Build, lint, and regression checks run against the proposed change.",
  },
  {
    icon: CircleCheck,
    label: "Human review",
    state: "Your call",
    title: "A branch for your team",
    body: "Inspect the diff, test the branch, and decide whether to open a pull request.",
  },
] as const;

function StageIcon({ name }: { name: LucideIcon }) {
  return <UiIcon icon={name} size={16} />;
}

export function RunPreview() {
  const [activeStage, setActiveStage] = useState(0);
  const stage = stages[activeStage];

  return (
    <div className="product-preview" role="group" aria-label="Interactive sample run">
      <div className="preview-top">
        <span className="preview-brand"><span className="preview-brand-mark">s</span> SDLC AGENT</span>
        <span className="preview-status"><i /> SAMPLE RUN</span>
      </div>
      <div className="preview-issue" aria-live="polite">
        <span className="preview-kicker">JIRA / PAY-248</span>
        <h3>{stage.title}</h3>
        <p>{stage.body}</p>
      </div>
      <div className="preview-run-label"><span>FIX RUN</span><span>#024</span></div>
      <div className="preview-steps" aria-label="Select a sample run stage">
        {stages.map((item, index) => (
          <button
            aria-pressed={activeStage === index}
            className={`preview-step${activeStage === index ? " active" : ""}`}
            key={item.label}
            onClick={() => setActiveStage(index)}
            type="button"
          >
            <span className="preview-step-icon"><StageIcon name={item.icon} /></span>
            <strong>{item.label}</strong>
            <span className="preview-step-state">{item.state}</span>
          </button>
        ))}
      </div>
      <div className="preview-footer">
        <span>BUILD <i /> LINT <i /> TEST</span>
        <span>ISOLATED SANDBOX</span>
      </div>
    </div>
  );
}
