import Link from "next/link";
import {
  ArrowDown,
  ArrowUpRight,
  Box,
  CircleCheck,
  FileText,
  GitBranch,
  Mail,
  Menu,
  MessageCircle,
  MessageSquare,
  Plus,
  Send,
  Ticket,
} from "lucide-react";
import { RevealObserver } from "./components/reveal-observer";
import { RunPreview } from "./components/run-preview";
import { UiIcon } from "./components/ui-icon";

const steps = [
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
    title: "Bring in the issue",
    body: "Link a Jira or Azure Boards item so the investigation starts with the reported problem and its acceptance criteria.",
    detail: "Jira or Azure Boards",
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
] as const;

const integrationGroups = [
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
    title: "The issue",
    body: "Add ticket context and acceptance criteria to guide the investigation.",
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
] as const;

const productFeatures = [
  {
    icon: "context",
    number: "01",
    title: "Repository and project context",
    body: "Connect a repository and add project guidance so the agent starts with the codebase and conventions your team already uses.",
  },
  {
    icon: "chat",
    number: "02",
    title: "Ticket-led investigation",
    body: "Bring in Jira or Azure Boards details and acceptance criteria to keep the investigation grounded in the reported work.",
  },
  {
    icon: "sandbox",
    number: "03",
    title: "Project-aware conversation",
    body: "Ask questions about the repository and ticket context before deciding whether to start a fix run.",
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
] as const;

const teamTypes = [
  {
    number: "01",
    title: "Product engineering",
    body: "Move from a reported issue to a focused change with the ticket and repository in view.",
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
] as const;

const faqs = [
  {
    question: "Which tools can I connect?",
    answer: "Connect a GitHub account and choose a repository, then link Jira or Azure Boards for ticket context. Slack, Microsoft Teams, Gmail, and Outlook are available for notifications.",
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
    answer: "Yes. Project-aware chat lets you discuss the repository and ticket context before deciding what work to send through the fix workflow.",
  },
  {
    question: "Is Telegram available?",
    answer: "Not yet. Telegram is marked as coming soon; the current notification options include Slack, Microsoft Teams, Gmail, and Outlook.",
  },
];

function FeatureIcon({ name }: { name: (typeof productFeatures)[number]["icon"] }) {
  const icons = { context: FileText, chat: MessageCircle, sandbox: Box, checks: CircleCheck };
  return <UiIcon icon={icons[name]} size={18} />;
}

function IntegrationGroupIcon({ name }: { name: (typeof integrationGroups)[number]["icon"] }) {
  return <FeatureIcon name={name} />;
}

function IntegrationToolIcon({ name }: { name: "repository" | "ticket" | "chat" | "mail" | "telegram" }) {
  const icons = { repository: GitBranch, ticket: Ticket, chat: MessageSquare, mail: Mail, telegram: Send };
  return <UiIcon icon={icons[name]} size={12} />;
}

export default function HomePage() {
  return (
    <main className="marketing">
      <header className="site-header">
        <Link className="brand" href="/" aria-label="SDLC Agent home">
          <span className="brand-symbol">s</span>
          <span>SDLC<span className="brand-light">Agent</span></span>
        </Link>
        <nav className="site-nav" aria-label="Main navigation">
          <a href="#product">About</a>
          <a href="#workflow">Workflow</a>
          <a href="#teams">For teams</a>
          <a href="#integrations">Integrations</a>
          <a href="#faq">FAQs</a>
        </nav>
        <div className="site-actions">
          <Link className="button button-quiet" href="/login">
            Sign in
          </Link>
          <Link className="button button-light" href="/login?intent=signup">
            Get started <UiIcon icon={ArrowUpRight} size={14} />
          </Link>
        </div>
        <details className="mobile-nav">
          <summary aria-label="Open navigation">
            <UiIcon icon={Menu} size={19} />
          </summary>
          <nav aria-label="Mobile navigation">
            <a href="#product">About</a>
            <a href="#workflow">Workflow</a>
            <a href="#teams">For teams</a>
            <a href="#integrations">Integrations</a>
            <a href="#faq">FAQs</a>
            <Link href="/login">Sign in</Link>
          </nav>
        </details>
      </header>

      <section className="hero-section">
        <div className="hero-copy">
          <div className="eyebrow"><span className="eyebrow-dot" /> AN AI ENGINEER FOR SOFTWARE TEAMS</div>
          <h1>From issue to<br /><span>review-ready code.</span></h1>
          <p className="hero-lede">
            SDLC Agent understands your repository, investigates the ticket,
            and prepares a focused fix your team can test before it ships.
          </p>
          <div className="hero-actions">
            <Link className="button button-lime button-large" href="/login?intent=signup">
              Get started <UiIcon icon={ArrowUpRight} size={15} />
            </Link>
          </div>
        </div>
        <a className="hero-scroll" href="#product" aria-label="Scroll to learn about SDLC Agent"><UiIcon icon={ArrowDown} size={16} /></a>
      </section>

      <div className="hero-marquee" aria-label="Ticket context, isolated sandbox, project checks, and human review">
        <div className="metrics-track" aria-hidden="true">
          {["TICKET CONTEXT", "ISOLATED SANDBOX", "PROJECT CHECKS", "HUMAN REVIEW", "TICKET CONTEXT", "ISOLATED SANDBOX", "PROJECT CHECKS", "HUMAN REVIEW"].map((item, index) => (
            <span className="metric-item" key={`${item}-${index}`}><i>/</i> {item}</span>
          ))}
        </div>
      </div>

      <section className="about-section" data-reveal id="product">
        <div className="section-marker"><span>01</span> WHO WE ARE</div>
        <div className="about-copy">
          <h2>Software issues have context. Give the agent all of it.</h2>
          <div className="about-detail">
            <p>
              SDLC Agent connects your ticket, repository, and team guardrails so
              the first proposed fix starts with the whole problem—not a blank prompt.
            </p>
            <a className="text-link" href="#workflow">See the workflow <UiIcon icon={ArrowDown} size={14} /></a>
          </div>
          <ul className="about-context-grid" aria-label="Context available to a run">
            <li>
              <span className="about-context-icon"><FeatureIcon name="context" /></span>
              <span><strong>Issue details</strong><small>Problem statement and acceptance criteria</small></span>
            </li>
            <li>
              <span className="about-context-icon"><FeatureIcon name="sandbox" /></span>
              <span><strong>Repository</strong><small>The codebase related to the reported work</small></span>
            </li>
            <li>
              <span className="about-context-icon"><FeatureIcon name="chat" /></span>
              <span><strong>Project guidance</strong><small>Team conventions and useful instructions</small></span>
            </li>
            <li>
              <span className="about-context-icon"><FeatureIcon name="checks" /></span>
              <span><strong>Project checks</strong><small>Build, lint, and test results to review</small></span>
            </li>
          </ul>
        </div>
      </section>

      <section className="work-section" data-reveal id="workflow">
        <div className="work-heading">
          <div className="section-marker"><span>02</span> A RUN, FROM START TO REVIEW</div>
          <h2>One issue.<br /><span>A focused fix.</span></h2>
        </div>
        <div className="work-feature">
          <div className="work-feature-art">
            <RunPreview />
          </div>
          <div className="work-feature-copy">
            <span className="work-overline">ILLUSTRATIVE FIX RUN / 024</span>
            <h3>From the reported bug to a branch your team can review.</h3>
            <p>
              The agent investigates the issue, prepares a focused change, and
              runs the project checks in an isolated sandbox. Your team decides
              what happens next.
            </p>
            <ul className="feature-points">
              <li><span>01</span> Ticket and repository context</li>
              <li><span>02</span> Isolated code changes</li>
              <li><span>03</span> Build, lint, and test results</li>
              <li><span>04</span> Developer-led review</li>
            </ul>
          </div>
        </div>
      </section>

      <section className="feature-section" data-reveal>
        <div className="feature-heading">
          <div>
            <div className="section-marker"><span>03</span> WHAT THE AGENT CAN DO</div>
            <h2>One workflow,<br /><span>with the details intact.</span></h2>
          </div>
          <p>Explore the parts of the workflow your team can use and review.</p>
        </div>
        <div className="capability-list">
          {productFeatures.map((feature, index) => (
            <details className="capability-item" data-reveal key={feature.number} open={index === 0}>
              <summary>
                <span className="capability-number">{feature.number}</span>
                <span className="capability-title">
                  <span className="capability-icon"><FeatureIcon name={feature.icon} /></span>
                  <strong>{feature.title}</strong>
                </span>
                <span className="capability-toggle"><UiIcon icon={Plus} size={17} /></span>
              </summary>
              <p>{feature.body}</p>
            </details>
          ))}
        </div>
      </section>

      <section className="team-section" data-reveal id="teams">
        <div className="team-heading">
          <div>
            <div className="section-marker"><span>04</span> BUILT FOR SOFTWARE TEAMS</div>
            <h2>For the people<br /><span>moving the product forward.</span></h2>
          </div>
          <p>Different teams, same need: useful context, visible work, and a human in control of the change.</p>
        </div>
        <div className="team-grid">
          {teamTypes.map((team) => (
            <article className="team-card" data-reveal key={team.number}>
              <div className="team-card-top">
                <span className="team-icon"><FeatureIcon name={team.icon} /></span>
                <span className="team-number">{team.number}</span>
              </div>
              <h3>{team.title}</h3>
              <p>{team.body}</p>
              <a href="#workflow" aria-label={`See the workflow for ${team.title}`}>
                Explore the workflow <UiIcon icon={ArrowUpRight} size={14} />
              </a>
            </article>
          ))}
        </div>
      </section>

      <section className="integration-section" data-reveal id="integrations">
        <div className="integration-heading">
          <div>
            <div className="section-marker"><span>05</span> YOUR EXISTING TOOLCHAIN</div>
            <h2>Bring the work together.<br /><span>Keep the tools you know.</span></h2>
          </div>
          <p>Connect the code, ticket, and team updates that already shape your software workflow.</p>
        </div>
        <div className="integration-groups">
          {integrationGroups.map((group) => (
            <article className="integration-group" key={group.label}>
              <div className="integration-group-top">
                <span className="integration-group-icon"><IntegrationGroupIcon name={group.icon} /></span>
                <span className="integration-group-label">{group.label}</span>
              </div>
              <h3>{group.title}</h3>
              <p>{group.body}</p>
              <div className="integration-tools">
                {group.tools.map((tool) => (
                  <span className={`integration-tool${tool.name === "Telegram" ? " integration-tool-soon" : ""}`} key={tool.name}>
                    <IntegrationToolIcon name={tool.icon} />
                    {tool.name}
                    {tool.name === "Telegram" && <small>Coming soon</small>}
                  </span>
                ))}
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="how-section" data-reveal id="how-it-works">
        <div className="section-heading">
          <div>
            <div className="section-marker"><span>06</span> THE PROCESS</div>
            <h2>Software work,<br /><span>with a better first pass.</span></h2>
          </div>
          <p>From repository setup to human review, each step stays visible and the final decision stays with your team.</p>
        </div>
        <div className="step-grid">
          {steps.map((step) => (
            <article className="step-card" data-reveal key={step.number}>
              <span className="step-number">{step.number}<span> / 04</span></span>
              <div className="step-content">
                <div className="step-content-heading">
                  <span className="step-icon"><FeatureIcon name={step.icon} /></span>
                  <h3>{step.title}</h3>
                </div>
                <p>{step.body}</p>
                <span className="step-detail">{step.detail}</span>
              </div>
              <span className="step-arrow"><UiIcon icon={ArrowUpRight} size={15} /></span>
            </article>
          ))}
        </div>
      </section>

      <section className="faq-section" data-reveal id="faq">
        <div className="faq-heading">
          <div className="section-marker"><span>07</span> GOOD TO KNOW</div>
          <h2>Questions,<br /><span>answered.</span></h2>
        </div>
        <div className="faq-list">
          {faqs.map((faq) => (
            <details className="faq-item" data-reveal key={faq.question}>
              <summary>{faq.question}<span><UiIcon icon={Plus} size={16} /></span></summary>
              <p>{faq.answer}</p>
            </details>
          ))}
        </div>
      </section>

      <section className="trust-section" data-reveal id="trust">
        <div className="trust-heading">
          <div className="section-marker"><span>08</span> A CLEARER HANDOFF</div>
          <h2>Traceable from issue<br /><span>to testable branch.</span></h2>
        </div>
        <div className="trust-copy">
          <p>See the context, activity, checks, and proposed change in the run. The agent prepares a first pass; your team decides what happens next.</p>
          <ul className="trust-list">
            <li><span>01</span> Ticket and repository context for the task</li>
            <li><span>02</span> Run activity and project-check results to review</li>
            <li><span>03</span> A developer tests the branch before opening a PR</li>
          </ul>
        </div>
      </section>

      <section className="closing-cta">
        <div><span className="eyebrow">START WITH THE WORK YOU ALREADY HAVE</span><h2>Bring your next issue.</h2><p>Connect a repository, add ticket context, and open your workspace.</p></div>
        <Link className="button button-light button-large" href="/login?intent=signup">Create your workspace <UiIcon icon={ArrowUpRight} size={15} /></Link>
      </section>

      <footer className="site-footer">
        <Link className="brand" href="/"><span className="brand-symbol">s</span><span>SDLC<span className="brand-light">Agent</span></span></Link>
        <nav className="footer-nav" aria-label="Footer navigation">
          <a href="#product">About</a><a href="#workflow">Workflow</a><a href="#teams">For teams</a><a href="#integrations">Integrations</a><a href="#faq">FAQs</a>
        </nav>
        <div className="footer-meta"><span>AI-assisted engineering, with your team in control.</span><span>© {new Date().getFullYear()} SDLC Agent</span></div>
      </footer>
      <RevealObserver />
    </main>
  );
}
