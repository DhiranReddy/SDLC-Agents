import Link from "next/link";
import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  Box,
  CircleCheck,
  FileText,
  GitBranch,
  Mail,
  Menu,
  MessageCircle,
  MessageSquare,
  Send,
  Ticket,
} from "lucide-react";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { RevealObserver } from "./components/reveal-observer";
import { RunPreview } from "./components/run-preview";
import { Logo } from "./components/ui";

type IconName = "context" | "chat" | "sandbox" | "checks";

const steps: ReadonlyArray<{ number: string; icon: IconName; title: string; body: string; detail: string }> = [
  {
    number: "01",
    icon: "context",
    title: "Connect your code",
    body: "Choose a repository from GitHub or Azure DevOps and set up the project your team wants the agent to understand.",
    detail: "Repository and project context",
  },
  {
    number: "02",
    icon: "chat",
    title: "Describe the work",
    body: "Ask for a bug fix, feature or enhancement in plain language. Link a Jira or Azure Boards item only if you want to use its details.",
    detail: "Direct request or optional ticket",
  },
  {
    number: "03",
    icon: "sandbox",
    title: "Prepare a focused change",
    body: "The agent investigates the code and works through the proposed change in an isolated run, with project checks along the way.",
    detail: "Build, lint, and test results",
  },
  {
    number: "04",
    icon: "checks",
    title: "Keep the final say",
    body: "Review the proposed diff and run activity, test the branch yourself, and decide whether it is ready for a pull request.",
    detail: "Developer-led review",
  },
];

type ToolIcon = "repository" | "ticket" | "chat" | "mail" | "telegram";

const integrationGroups: ReadonlyArray<{
  icon: IconName;
  label: string;
  title: string;
  body: string;
  tools: ReadonlyArray<{ name: string; icon: ToolIcon }>;
}> = [
  {
    icon: "context",
    label: "SOURCE CONTROL",
    title: "Your code",
    body: "Choose the repository the agent should inspect and work against.",
    tools: [
      { name: "GitHub", icon: "repository" },
      { name: "Azure DevOps", icon: "repository" },
    ],
  },
  {
    icon: "checks",
    label: "WORK TRACKING",
    title: "Optional ticket context",
    body: "Bring in ticket details and acceptance criteria when the work already lives in Jira or Azure Boards.",
    tools: [
      { name: "Jira", icon: "ticket" },
      { name: "Azure Boards", icon: "ticket" },
    ],
  },
  {
    icon: "chat",
    label: "TEAM UPDATES",
    title: "The conversation",
    body: "Keep run updates close to your team's existing communication tools.",
    tools: [
      { name: "Slack", icon: "chat" },
      { name: "Microsoft Teams", icon: "chat" },
      { name: "Gmail", icon: "mail" },
      { name: "Outlook", icon: "mail" },
      { name: "Telegram", icon: "telegram" },
    ],
  },
];

const productFeatures: ReadonlyArray<{ icon: IconName; number: string; title: string; body: string }> = [
  {
    icon: "context",
    number: "01",
    title: "Repository and project context",
    body: "Connect a repository and add project guidance so the agent starts with the codebase and conventions your team already uses.",
  },
  {
    icon: "chat",
    number: "02",
    title: "Request-led investigation",
    body: "Describe a bug, feature or enhancement directly, or optionally bring in Jira or Azure Boards details and acceptance criteria.",
  },
  {
    icon: "sandbox",
    number: "03",
    title: "Project-aware conversation",
    body: "Ask questions about the repository and request context before deciding whether to start a work run.",
  },
  {
    icon: "checks",
    number: "04",
    title: "Isolated change preparation",
    body: "The agent prepares proposed changes in an isolated run, separate from your main branch.",
  },
  {
    icon: "checks",
    number: "05",
    title: "Visible project checks",
    body: "Review the build, lint, and test results for the proposed change before your team takes it further.",
  },
  {
    icon: "chat",
    number: "06",
    title: "Developer-controlled handoff",
    body: "Inspect the diff, test the branch, and decide whether it is ready for a pull request. The final call stays with your team.",
  },
];

const teamTypes: ReadonlyArray<{ number: string; title: string; body: string; icon: IconName }> = [
  {
    number: "01",
    title: "Product engineering",
    body: "Move from a bug, feature or enhancement request to a focused change with repository context in view.",
    icon: "context",
  },
  {
    number: "02",
    title: "Platform teams",
    body: "Explore code and project guidance before handing a scoped change to review.",
    icon: "sandbox",
  },
  {
    number: "03",
    title: "Engineering leads",
    body: "Keep run activity, project checks, and the proposed diff visible to reviewers.",
    icon: "checks",
  },
  {
    number: "04",
    title: "Lean software teams",
    body: "Use project-aware chat to investigate work without losing ownership of the result.",
    icon: "chat",
  },
];

const aboutContext: ReadonlyArray<{ icon: IconName; title: string; body: string }> = [
  { icon: "context", title: "Issue details", body: "Problem statement and acceptance criteria" },
  { icon: "sandbox", title: "Repository", body: "The codebase related to the reported work" },
  { icon: "chat", title: "Project guidance", body: "Team conventions and useful instructions" },
  { icon: "checks", title: "Project checks", body: "Build, lint, and test results to review" },
];

const faqs = [
  {
    question: "How do I sign up?",
    answer: "Create an account with GitHub, Google, or your email and a password. Signing up with GitHub also connects your repositories, so you can pick a public or private repository straight away.",
  },
  {
    question: "Which tools can I connect?",
    answer: "Choose a repository from GitHub or Azure DevOps. You can ask for code changes directly in chat; Jira and Azure Boards are optional for importing tickets. Slack, Microsoft Teams, Gmail, and Outlook are available for notifications.",
  },
  {
    question: "Does the agent merge changes or open pull requests automatically?",
    answer: "No. The agent prepares a branch and test results for your team. A developer reviews and tests the change, then decides whether to open a pull request.",
  },
  {
    question: "How are code changes isolated?",
    answer: "Runs execute in a resource-limited sandbox. Repository and ticket content are treated as untrusted input, and run activity is available for review.",
  },
  {
    question: "Can I use the agent before starting a run?",
    answer: "Yes. Project-aware chat lets you describe a bug, feature or enhancement, review a plan for larger changes, and decide when to start a run. You do not need a ticket.",
  },
  {
    question: "Is Telegram available?",
    answer: "Not yet. Telegram is marked as coming soon; the current notification options include Slack, Microsoft Teams, Gmail, and Outlook.",
  },
];

const navLinks = [
  { href: "#product", label: "About" },
  { href: "#workflow", label: "Workflow" },
  { href: "#teams", label: "For teams" },
  { href: "#integrations", label: "Integrations" },
  { href: "#faq", label: "FAQs" },
];

const marqueeItems = ["TICKET CONTEXT", "ISOLATED SANDBOX", "PROJECT CHECKS", "HUMAN REVIEW"];

const featureIcons: Record<IconName, LucideIcon> = {
  context: FileText,
  chat: MessageCircle,
  sandbox: Box,
  checks: CircleCheck,
};

const toolIcons: Record<ToolIcon, LucideIcon> = {
  repository: GitBranch,
  ticket: Ticket,
  chat: MessageSquare,
  mail: Mail,
  telegram: Send,
};

/** Hidden state applies only once RevealObserver adds `has-reveal` (never with reduced motion). */
const reveal =
  "transition-[opacity,translate] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] [html.has-reveal_&:not(.is-visible)]:translate-y-4 [html.has-reveal_&:not(.is-visible)]:opacity-0";

const container = "mx-auto w-full max-w-6xl px-5 sm:px-8";

const liftCard =
  "rounded-2xl border bg-card shadow-xs transition-[translate,box-shadow,border-color] duration-200 hover:-translate-y-0.5 hover:border-foreground/15 hover:shadow-[0_12px_32px_-16px_rgba(16,24,40,.22)]";

function FeatureIcon({ name, className }: { name: IconName; className?: string }) {
  const Icon = featureIcons[name];
  return (
    <span
      className={cn(
        "grid size-9 shrink-0 place-items-center rounded-lg border bg-background text-foreground shadow-xs",
        className,
      )}
    >
      <Icon aria-hidden="true" className="size-[18px]" strokeWidth={1.75} />
    </span>
  );
}

function SectionMarker({ number, children }: { number: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 font-mono text-[11px] font-medium tracking-[0.14em] text-muted-foreground">
      <span className="inline-flex h-6 min-w-8 items-center justify-center rounded-md border bg-card px-1.5 text-foreground tabular-nums shadow-xs">
        {number}
      </span>
      <span aria-hidden="true" className="h-px w-6 bg-border" />
      <span>{children}</span>
    </div>
  );
}

function SectionTitle({ children, muted, className }: { children: ReactNode; muted: ReactNode; className?: string }) {
  return (
    <h2
      className={cn(
        "mt-5 text-[34px] leading-[1.05] font-semibold tracking-[-0.035em] text-balance text-foreground sm:text-5xl",
        className,
      )}
    >
      {children}
      <br />
      <span className="text-muted-foreground">{muted}</span>
    </h2>
  );
}

function SectionHeading({
  number,
  label,
  title,
  muted,
  description,
}: {
  number: string;
  label: string;
  title: ReactNode;
  muted: ReactNode;
  description?: ReactNode;
}) {
  return (
    <div className={cn("grid gap-6 md:grid-cols-[1fr_minmax(0,22rem)] md:items-end", reveal)} data-reveal>
      <div>
        <SectionMarker number={number}>{label}</SectionMarker>
        <SectionTitle muted={muted}>{title}</SectionTitle>
      </div>
      {description && <p className="text-[15px] leading-relaxed text-pretty text-muted-foreground md:pb-1.5">{description}</p>}
    </div>
  );
}

function NumberedList({ items }: { items: string[] }) {
  return (
    <ul className="divide-y rounded-xl border bg-card">
      {items.map((item, index) => (
        <li key={item} className="flex items-center gap-4 px-4 py-3 text-sm text-foreground">
          <span className="font-mono text-xs text-muted-foreground tabular-nums">{String(index + 1).padStart(2, "0")}</span>
          {item}
        </li>
      ))}
    </ul>
  );
}

export default function HomePage() {
  const year = new Date().getFullYear();

  return (
    <main className="relative min-h-svh bg-background text-foreground">
      {/* Header */}
      <header className="sticky top-0 z-40 border-b border-border/60 bg-background/80 backdrop-blur-md supports-[backdrop-filter]:bg-background/70">
        <div className={cn(container, "flex h-16 items-center gap-6")}>
          <Logo />
          <nav className="ml-4 hidden items-center gap-1 md:flex" aria-label="Main navigation">
            {navLinks.map((link) => (
              <a
                key={link.href}
                href={link.href}
                className="rounded-md px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                {link.label}
              </a>
            ))}
          </nav>
          <div className="ml-auto hidden items-center gap-2 md:flex">
            <Button asChild variant="ghost" size="lg">
              <Link href="/login">Sign in</Link>
            </Button>
            <Button asChild size="lg" className="px-3.5">
              <Link href="/login?intent=signup">
                Get started <ArrowUpRight data-icon="inline-end" aria-hidden="true" />
              </Link>
            </Button>
          </div>
          <Sheet>
            <SheetTrigger asChild>
              <Button variant="outline" size="icon-lg" className="ml-auto md:hidden" aria-label="Open navigation">
                <Menu aria-hidden="true" />
              </Button>
            </SheetTrigger>
            <SheetContent side="right" className="w-[85%] max-w-xs gap-0 p-0">
              <SheetHeader className="border-b p-5">
                <SheetTitle className="sr-only">Navigation</SheetTitle>
                <SheetDescription className="sr-only">Jump to a section or sign in.</SheetDescription>
                <Logo />
              </SheetHeader>
              <nav aria-label="Mobile navigation" className="flex flex-1 flex-col gap-1 p-3">
                {navLinks.map((link) => (
                  <SheetClose asChild key={link.href}>
                    <a
                      href={link.href}
                      className="flex items-center justify-between rounded-lg px-3 py-2.5 text-[15px] font-medium text-foreground transition-colors hover:bg-muted"
                    >
                      {link.label}
                      <ArrowRight aria-hidden="true" className="size-4 text-muted-foreground" />
                    </a>
                  </SheetClose>
                ))}
              </nav>
              <div className="flex flex-col gap-2 border-t p-5">
                <Button asChild variant="outline" size="lg" className="h-10">
                  <Link href="/login">Sign in</Link>
                </Button>
                <Button asChild size="lg" className="h-10">
                  <Link href="/login?intent=signup">
                    Get started <ArrowUpRight data-icon="inline-end" aria-hidden="true" />
                  </Link>
                </Button>
              </div>
            </SheetContent>
          </Sheet>
        </div>
      </header>

      {/* Hero */}
      <section className="relative isolate overflow-hidden border-b">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
          <div className="absolute inset-0 bg-[linear-gradient(to_right,var(--border)_1px,transparent_1px),linear-gradient(to_bottom,var(--border)_1px,transparent_1px)] bg-[size:56px_56px] [mask-image:radial-gradient(ellipse_70%_60%_at_50%_0%,#000_40%,transparent_100%)] opacity-70" />
          <div className="absolute top-[-20%] left-1/2 h-[520px] w-[min(1100px,140%)] -translate-x-1/2 rounded-full bg-[radial-gradient(closest-side,color-mix(in_srgb,var(--brand-accent)_22%,transparent),transparent)] blur-2xl" />
          <div className="absolute inset-x-0 bottom-0 h-32 bg-gradient-to-b from-transparent to-background" />
        </div>
        <div className={cn(container, "flex min-h-[calc(100svh-4rem)] flex-col items-center justify-center py-24 text-center sm:py-32")}>
          <div className="animate-fade-up">
            <Badge
              variant="outline"
              className="h-7 gap-2 rounded-full bg-card/80 px-3 font-mono text-[11px] font-medium tracking-[0.12em] text-muted-foreground shadow-xs backdrop-blur"
            >
              <span className="size-1.5 rounded-full bg-brand-accent" aria-hidden="true" />
              AN AI ENGINEER FOR SOFTWARE TEAMS
            </Badge>
          </div>
          <h1 className="mt-7 animate-fade-up text-[44px] leading-[0.98] font-semibold tracking-[-0.05em] text-balance text-foreground [animation-delay:80ms] sm:text-7xl lg:text-[88px]">
            From request to
            <br />
            <span className="bg-gradient-to-b from-foreground/70 to-muted-foreground bg-clip-text text-transparent">review-ready code.</span>
          </h1>
          <p className="mt-7 max-w-xl animate-fade-up text-base leading-relaxed text-pretty text-muted-foreground [animation-delay:160ms] sm:text-lg">
            SDLC Agent understands your repository, works from a direct request
            or optional ticket, and prepares a focused change your team can test.
          </p>
          <div className="mt-9 flex animate-fade-up flex-wrap items-center justify-center gap-3 [animation-delay:240ms]">
            <Button asChild size="lg" className="h-11 rounded-xl px-5 text-[15px] shadow-[0_8px_24px_-12px_rgba(16,24,40,.5)]">
              <Link href="/login?intent=signup">
                Get started <ArrowUpRight data-icon="inline-end" aria-hidden="true" />
              </Link>
            </Button>
            <Button asChild variant="ghost" size="lg" className="h-11 rounded-xl px-4 text-[15px] text-muted-foreground">
              <a href="#workflow">See the workflow</a>
            </Button>
          </div>
        </div>
        <a
          className="absolute bottom-8 left-1/2 grid size-10 -translate-x-1/2 place-items-center rounded-full border bg-card/80 text-muted-foreground shadow-xs backdrop-blur transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          href="#product"
          aria-label="Scroll to learn about SDLC Agent"
        >
          <ArrowDown aria-hidden="true" className="size-4 motion-safe:animate-bounce" />
        </a>
      </section>

      {/* Marquee */}
      <div
        className="relative overflow-hidden border-b bg-card py-4 [mask-image:linear-gradient(to_right,transparent,#000_10%,#000_90%,transparent)]"
        aria-label="Direct requests, optional ticket context, isolated sandbox, project checks, and human review"
        role="img"
      >
        <div className="flex w-max animate-marquee" aria-hidden="true">
          {[...marqueeItems, ...marqueeItems, ...marqueeItems, ...marqueeItems].map((item, index) => (
            <span
              className="flex shrink-0 items-center gap-3 px-8 font-mono text-xs font-medium tracking-[0.16em] whitespace-nowrap text-muted-foreground"
              key={`${item}-${index}`}
            >
              <span className="text-brand-accent">/</span> {item}
            </span>
          ))}
        </div>
      </div>

      {/* 01 About */}
      <section id="product" className="scroll-mt-16 py-24 sm:py-32">
        <div className={cn(container, "grid gap-12 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:gap-16")}>
          <div className={reveal} data-reveal>
            <SectionMarker number="01">WHO WE ARE</SectionMarker>
            <h2 className="mt-5 text-[34px] leading-[1.05] font-semibold tracking-[-0.035em] text-balance sm:text-5xl">
              Software requests have context. <span className="text-muted-foreground">Give the agent all of it.</span>
            </h2>
            <p className="mt-6 max-w-lg text-base leading-relaxed text-pretty text-muted-foreground">
              SDLC Agent connects your request, repository, and team guardrails so
              the first proposed change starts with the problem—not a blank prompt.
            </p>
            <Button asChild variant="link" className="mt-4 h-auto px-0 text-sm">
              <a href="#workflow">
                See the workflow <ArrowDown data-icon="inline-end" aria-hidden="true" />
              </a>
            </Button>
          </div>
          <ul className={cn("grid gap-3 sm:grid-cols-2", reveal)} data-reveal aria-label="Context available to a run">
            {aboutContext.map((item) => (
              <li key={item.title} className={cn(liftCard, "flex flex-col gap-4 p-5")}>
                <FeatureIcon name={item.icon} />
                <div>
                  <strong className="block text-[15px] font-semibold tracking-tight">{item.title}</strong>
                  <small className="mt-1 block text-sm leading-relaxed text-muted-foreground">{item.body}</small>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* 02 Workflow */}
      <section id="workflow" className="scroll-mt-16 border-y bg-card/50 py-24 sm:py-32">
        <div className={container}>
          <div className={reveal} data-reveal>
            <SectionMarker number="02">A RUN, FROM START TO REVIEW</SectionMarker>
            <SectionTitle muted="A focused change.">One request.</SectionTitle>
          </div>
          <div className="mt-14 grid items-center gap-12 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:gap-16">
            <div className={cn("relative", reveal)} data-reveal>
              <div
                aria-hidden="true"
                className="absolute -inset-6 -z-0 rounded-[28px] bg-[radial-gradient(ellipse_at_center,color-mix(in_srgb,var(--brand-accent)_16%,transparent),transparent_70%)]"
              />
              <div className="relative">
                <RunPreview />
              </div>
            </div>
            <div className={reveal} data-reveal>
              <span className="font-mono text-[11px] font-medium tracking-[0.14em] text-brand-accent">ILLUSTRATIVE FIX RUN / 024</span>
              <h3 className="mt-3 text-2xl leading-tight font-semibold tracking-[-0.025em] text-balance sm:text-[28px]">
                From a direct request to a branch your team can review.
              </h3>
              <p className="mt-4 text-[15px] leading-relaxed text-pretty text-muted-foreground">
                The agent investigates the request, prepares a focused change, and
                runs the project checks in an isolated sandbox. Your team decides
                what happens next.
              </p>
              <div className="mt-6">
                <NumberedList
                  items={[
                    "Request and repository context",
                    "Isolated code changes",
                    "Build, lint, and test results",
                    "Developer-led review",
                  ]}
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 03 Capabilities */}
      <section className="py-24 sm:py-32">
        <div className={container}>
          <SectionHeading
            number="03"
            label="WHAT THE AGENT CAN DO"
            title="One workflow,"
            muted="with the details intact."
            description="Explore the parts of the workflow your team can use and review."
          />
          <div className={cn("mt-12 overflow-hidden rounded-2xl border bg-card shadow-xs", reveal)} data-reveal>
            <Accordion type="single" collapsible defaultValue={productFeatures[0].number}>
              {productFeatures.map((feature) => (
                <AccordionItem key={feature.number} value={feature.number} className="border-b last:border-b-0">
                  <AccordionTrigger className="items-center gap-4 rounded-none px-5 py-5 hover:bg-muted/40 hover:no-underline sm:px-6">
                    <span className="flex min-w-0 flex-1 items-center gap-4">
                      <span className="w-6 font-mono text-xs text-muted-foreground tabular-nums">{feature.number}</span>
                      <FeatureIcon name={feature.icon} className="size-8" />
                      <span className="text-base font-semibold tracking-tight text-foreground sm:text-[17px]">{feature.title}</span>
                    </span>
                  </AccordionTrigger>
                  <AccordionContent className="px-5 pb-5 sm:px-6 sm:pl-[6.75rem]">
                    <p className="max-w-2xl text-[15px] leading-relaxed text-pretty text-muted-foreground">{feature.body}</p>
                  </AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
          </div>
        </div>
      </section>

      {/* 04 Teams */}
      <section id="teams" className="scroll-mt-16 border-y bg-card/50 py-24 sm:py-32">
        <div className={container}>
          <SectionHeading
            number="04"
            label="BUILT FOR SOFTWARE TEAMS"
            title="For the people"
            muted="moving the product forward."
            description="Different teams, same need: useful context, visible work, and a human in control of the change."
          />
          <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {teamTypes.map((team) => (
              <div key={team.number} className={reveal} data-reveal>
                <article className={cn(liftCard, "group flex h-full flex-col p-6")}>
                  <div className="flex items-start justify-between">
                    <FeatureIcon name={team.icon} />
                    <span className="font-mono text-xs text-muted-foreground tabular-nums">{team.number}</span>
                  </div>
                  <h3 className="mt-8 text-lg font-semibold tracking-tight">{team.title}</h3>
                  <p className="mt-2 flex-1 text-sm leading-relaxed text-pretty text-muted-foreground">{team.body}</p>
                  <a
                    href="#workflow"
                    aria-label={`See the workflow for ${team.title}`}
                    className="mt-6 inline-flex items-center gap-1.5 text-sm font-medium text-foreground underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                  >
                    Explore the workflow
                    <ArrowUpRight aria-hidden="true" className="size-3.5 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                  </a>
                </article>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 05 Integrations */}
      <section id="integrations" className="scroll-mt-16 py-24 sm:py-32">
        <div className={container}>
          <SectionHeading
            number="05"
            label="YOUR EXISTING TOOLCHAIN"
            title="Bring the work together."
            muted="Keep the tools you know."
            description="Connect the code, optional ticket context, and team updates that already shape your software workflow."
          />
          <div className="mt-12 grid gap-4 lg:grid-cols-3">
            {integrationGroups.map((group) => (
              <div key={group.label} className={reveal} data-reveal>
                <article className={cn(liftCard, "flex h-full flex-col p-6")}>
                  <div className="flex items-center gap-3">
                    <FeatureIcon name={group.icon} />
                    <span className="font-mono text-[11px] font-medium tracking-[0.14em] text-muted-foreground">{group.label}</span>
                  </div>
                  <h3 className="mt-6 text-lg font-semibold tracking-tight">{group.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-pretty text-muted-foreground">{group.body}</p>
                  <Separator className="my-5" />
                  <ul className="flex flex-wrap gap-2" aria-label={`${group.title} integrations`}>
                    {group.tools.map((tool) => {
                      const Icon = toolIcons[tool.icon];
                      const soon = tool.name === "Telegram";
                      return (
                        <li
                          key={tool.name}
                          className={cn(
                            "inline-flex h-8 items-center gap-1.5 rounded-lg border bg-background px-2.5 text-[13px] font-medium",
                            soon ? "border-dashed text-muted-foreground" : "text-foreground",
                          )}
                        >
                          <Icon aria-hidden="true" className="size-3.5 text-muted-foreground" strokeWidth={1.75} />
                          {tool.name}
                          {soon && (
                            <Badge variant="secondary" className="ml-0.5 h-5 rounded-md px-1.5 text-[10px] font-medium">
                              Coming soon
                            </Badge>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </article>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 06 Process */}
      <section id="how-it-works" className="scroll-mt-16 border-y bg-card/50 py-24 sm:py-32">
        <div className={container}>
          <SectionHeading
            number="06"
            label="THE PROCESS"
            title="Software work,"
            muted="with a better first pass."
            description="From repository setup to human review, each step stays visible and the final decision stays with your team."
          />
          <ol className="relative mt-12 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            {steps.map((step) => (
              <li key={step.number} className={reveal} data-reveal>
                <article className={cn(liftCard, "group flex h-full flex-col p-6")}>
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-sm font-medium text-foreground tabular-nums">
                      {step.number}
                      <span className="text-muted-foreground"> / 04</span>
                    </span>
                    <ArrowUpRight
                      aria-hidden="true"
                      className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-foreground"
                    />
                  </div>
                  <div className="mt-8 flex items-center gap-3">
                    <FeatureIcon name={step.icon} className="size-8" />
                    <h3 className="text-base font-semibold tracking-tight">{step.title}</h3>
                  </div>
                  <p className="mt-3 flex-1 text-sm leading-relaxed text-pretty text-muted-foreground">{step.body}</p>
                  <span className="mt-6 inline-flex w-fit items-center gap-1.5 rounded-md bg-muted px-2 py-1 font-mono text-[11px] text-muted-foreground">
                    <CircleCheck aria-hidden="true" className="size-3" />
                    {step.detail}
                  </span>
                </article>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* 07 FAQ */}
      <section id="faq" className="scroll-mt-16 py-24 sm:py-32">
        <div className={cn(container, "grid gap-12 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:gap-16")}>
          <div className={cn("lg:sticky lg:top-28 lg:self-start", reveal)} data-reveal>
            <SectionMarker number="07">GOOD TO KNOW</SectionMarker>
            <SectionTitle muted="answered.">Questions,</SectionTitle>
          </div>
          <div className={reveal} data-reveal>
            <Accordion type="single" collapsible className="rounded-2xl border bg-card px-5 shadow-xs sm:px-6">
              {faqs.map((faq, index) => (
                <AccordionItem key={faq.question} value={`faq-${index}`}>
                  <AccordionTrigger className="py-5 text-[15px] font-semibold tracking-tight hover:no-underline sm:text-base">
                    {faq.question}
                  </AccordionTrigger>
                  <AccordionContent className="pb-5">
                    <p className="max-w-2xl text-[15px] leading-relaxed text-pretty text-muted-foreground">{faq.answer}</p>
                  </AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
          </div>
        </div>
      </section>

      {/* 08 Trust */}
      <section id="trust" className="scroll-mt-16 border-t bg-card/50 py-24 sm:py-32">
        <div className={cn(container, "grid gap-12 lg:grid-cols-2 lg:gap-16")}>
          <div className={reveal} data-reveal>
            <SectionMarker number="08">A CLEARER HANDOFF</SectionMarker>
            <SectionTitle muted="to testable branch.">Traceable from request</SectionTitle>
          </div>
          <div className={cn("flex flex-col justify-end gap-6", reveal)} data-reveal>
            <p className="text-base leading-relaxed text-pretty text-muted-foreground">
              See the context, activity, checks, and proposed change in the run. The agent prepares a first pass; your team decides what happens next.
            </p>
            <NumberedList
              items={[
                "Request and repository context for the task",
                "Run activity and project-check results to review",
                "A developer tests the branch before opening a PR",
              ]}
            />
          </div>
        </div>
      </section>

      {/* Closing CTA */}
      <section className="px-5 pb-24 sm:px-8 sm:pb-32">
        <div
          className={cn(
            "relative isolate mx-auto max-w-6xl overflow-hidden rounded-3xl bg-brand px-6 py-14 text-[#e8eded] sm:px-12 sm:py-16",
            reveal,
          )}
          data-reveal
        >
          <div
            aria-hidden="true"
            className="absolute inset-0 -z-10 bg-[linear-gradient(to_right,rgba(255,255,255,.06)_1px,transparent_1px),linear-gradient(to_bottom,rgba(255,255,255,.06)_1px,transparent_1px)] bg-[size:40px_40px] [mask-image:radial-gradient(ellipse_at_right,#000_20%,transparent_70%)]"
          />
          <div className="flex flex-col gap-8 md:flex-row md:items-end md:justify-between">
            <div>
              <span className="font-mono text-[11px] font-medium tracking-[0.14em] text-[#9fb0b4]">START WITH THE WORK YOU ALREADY HAVE</span>
              <h2 className="mt-4 text-4xl leading-[1.02] font-semibold tracking-[-0.04em] text-white sm:text-5xl">Bring your next request.</h2>
              <p className="mt-4 max-w-md text-[15px] leading-relaxed text-[#b7c3c6]">
                Connect a repository and describe what you want to build or fix. Add ticket context only if you need it.
              </p>
            </div>
            <Button
              asChild
              size="lg"
              className="h-11 shrink-0 rounded-xl bg-highlight px-5 text-[15px] text-[#17191a] hover:bg-white"
            >
              <Link href="/login?intent=signup">
                Create your workspace <ArrowUpRight data-icon="inline-end" aria-hidden="true" />
              </Link>
            </Button>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t bg-card">
        <div className={cn(container, "flex flex-col gap-8 py-10")}>
          <div className="flex flex-col gap-6 md:flex-row md:items-center md:justify-between">
            <Logo />
            <nav className="flex flex-wrap gap-x-6 gap-y-2" aria-label="Footer navigation">
              {navLinks.map((link) => (
                <a key={link.href} href={link.href} className="text-sm text-muted-foreground transition-colors hover:text-foreground">
                  {link.label}
                </a>
              ))}
            </nav>
          </div>
          <Separator />
          <div className="flex flex-col gap-2 text-sm text-muted-foreground sm:flex-row sm:justify-between">
            <span>AI-assisted engineering, with your team in control.</span>
            <span className="tabular-nums">© {year} SDLC Agent</span>
          </div>
        </div>
      </footer>
      <RevealObserver />
    </main>
  );
}
