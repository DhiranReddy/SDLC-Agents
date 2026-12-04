import Link from "next/link";
import { Button } from "@/components/ui/button";

const sections = [
  { key: "overview", label: "Project", suffix: "" },
  { key: "lifecycle", label: "Delivery & health", suffix: "/lifecycle" },
  { key: "quality", label: "Quality", suffix: "/quality" },
  { key: "monitoring", label: "Monitoring", suffix: "/monitoring" },
  { key: "insights", label: "Insights", suffix: "/insights" },
] as const;

export function ProjectSectionNav({ projectId, active }: { projectId: string; active: typeof sections[number]["key"] }) {
  return <nav aria-label="Project sections" className="flex flex-wrap gap-1 rounded-xl border bg-card p-1.5">
    {sections.map((section) => <Button key={section.key} asChild size="sm" variant={active === section.key ? "secondary" : "ghost"}>
      <Link href={`/projects/${projectId}${section.suffix}`} aria-current={active === section.key ? "page" : undefined}>{section.label}</Link>
    </Button>)}
  </nav>;
}
