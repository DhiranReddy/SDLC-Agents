import Link from "next/link";
import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import {
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CircleX,
  Code,
  GitPullRequest,
  LoaderCircle,
  MessageCircleQuestion,
  PackageCheck,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import type { Role, RunStatus } from "@/lib/api";
import { roleLabel } from "@/lib/roles";
import { cn } from "@/lib/utils";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";

/* ---------- Brand ---------- */

export function LogoMark({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("inline-grid shrink-0 place-items-center rounded-[9px] bg-[#dfe6e8] font-extrabold leading-none text-[#24311e] shadow-[inset_0_-1px_0_rgba(0,0,0,.06)] dark:bg-secondary dark:text-foreground", className)}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.66) }}
    >
      s
    </span>
  );
}

export function Logo({ href = "/", className, hideWord = false }: { href?: string; className?: string; hideWord?: boolean }) {
  return (
    <Link href={href} className={cn("inline-flex items-center gap-2.5 text-foreground", className)}>
      <LogoMark />
      <span className="sr-only">SDLC Agent home</span>
      {!hideWord && (
        <span aria-hidden="true" className="text-[17px] font-bold tracking-[-0.045em] whitespace-nowrap">
          SDLC{" "}<span className="font-normal text-muted-foreground">Agent</span>
        </span>
      )}
    </Link>
  );
}

/* ---------- Page scaffolding ---------- */

export function Page({ children, className, narrow = false }: { children: ReactNode; className?: string; narrow?: boolean }) {
  return <div className={cn("mx-auto flex min-w-0 w-full flex-col gap-6 px-4 py-6 [overflow-wrap:anywhere] md:px-8 md:py-8", narrow ? "max-w-3xl" : "max-w-6xl", className)}>{children}</div>;
}

export function PageHeader({ eyebrow, title, description, actions }: { eyebrow?: string; title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0 space-y-1.5">
        {eyebrow && <Eyebrow>{eyebrow}</Eyebrow>}
        <h1 className="text-2xl font-semibold tracking-tight text-balance md:text-[28px]">{title}</h1>
        {description && <p className="max-w-2xl text-[15px] text-pretty text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("text-[11px] font-semibold tracking-[0.12em] text-muted-foreground uppercase", className)}>{children}</p>;
}

/* ---------- Status ---------- */

export type Tone = "neutral" | "brand" | "success" | "warning" | "danger" | "info";

export const toneClasses: Record<Tone, string> = {
  neutral: "bg-muted text-muted-foreground",
  brand: "bg-secondary text-foreground",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-destructive",
  info: "bg-info-soft text-info",
};

const toneBadge: Record<Tone, string> = {
  neutral: "border-border bg-muted text-muted-foreground",
  brand: "border-border bg-secondary text-foreground",
  success: "border-success/20 bg-success-soft text-success",
  warning: "border-warning/25 bg-warning-soft text-warning",
  danger: "border-destructive/20 bg-danger-soft text-destructive",
  info: "border-info/20 bg-info-soft text-info",
};

export function StatusBadge({ tone = "neutral", icon: Icon, spin, children, className }: { tone?: Tone; icon?: LucideIcon; spin?: boolean; children: ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium whitespace-nowrap", toneBadge[tone], className)}>
      {Icon && <Icon className={cn("size-3.5", spin && "animate-spin")} aria-hidden="true" />}
      {children}
    </span>
  );
}

const activeStatuses: RunStatus[] = ["queued", "cloning", "preparing", "fixing", "verifying", "pushing"];
export const isActiveRun = (status: RunStatus) => activeStatuses.includes(status);

export function runTone(status: RunStatus): Tone {
  if (isActiveRun(status)) return "info";
  if (status === "needs_input" || status === "prepared") return "warning";
  if (status === "ready_for_test") return "success";
  if (status === "pr_raised" || status === "merged") return "brand";
  if (status === "failed") return "danger";
  return "neutral";
}

const runLabel: Partial<Record<RunStatus, string>> = {
  ready_for_test: "Ready to test",
  needs_input: "Needs input",
  prepared: "Prepared (waiting for push)",
  pr_raised: "PR raised",
};

export function runStatusLabel(status: RunStatus): string {
  return runLabel[status] ?? status.charAt(0).toUpperCase() + status.slice(1).replaceAll("_", " ");
}

export function RunBadge({ status, className }: { status: RunStatus; className?: string }) {
  const icon = isActiveRun(status) && status !== "queued" ? LoaderCircle
    : status === "queued" ? CircleDashed
    : status === "needs_input" ? MessageCircleQuestion
    : status === "prepared" ? PackageCheck
    : status === "ready_for_test" ? CircleCheck
    : status === "pr_raised" || status === "merged" ? GitPullRequest
    : status === "failed" ? CircleX
    : CircleMinus;
  return <StatusBadge tone={runTone(status)} icon={icon} spin={isActiveRun(status) && status !== "queued"} className={cn(status === "prepared" && "border-dashed", className)}>{runStatusLabel(status)}</StatusBadge>;
}

/* ---------- Roles ---------- */

const roleTone: Record<Role, Tone> = { super_admin: "brand", developer: "info", contributor: "neutral" };
const roleIcon: Record<Role, LucideIcon> = { super_admin: ShieldCheck, developer: Code, contributor: UserRound };

export function RoleBadge({ role, className }: { role: Role; className?: string }) {
  return <StatusBadge tone={roleTone[role] ?? "neutral"} icon={roleIcon[role]} className={className}>{roleLabel(role)}</StatusBadge>;
}

/* ---------- Content blocks ---------- */

export function IconTile({ icon: Icon, tone = "neutral", className, children }: { icon?: LucideIcon; tone?: Tone; className?: string; children?: ReactNode }) {
  return (
    <span className={cn("grid size-9 shrink-0 place-items-center rounded-lg", toneClasses[tone], className)}>
      {Icon ? <Icon className="size-4" aria-hidden="true" /> : children}
    </span>
  );
}

export function StatCard({ icon, label, value, hint, href, tone = "neutral" }: { icon: LucideIcon; label: string; value: ReactNode; hint?: string; href?: string; tone?: Tone }) {
  const body = (
    <>
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium text-muted-foreground">{label}</span>
        <IconTile icon={icon} tone={tone} className="size-8" />
      </div>
      <div className="mt-3 text-3xl font-semibold tracking-tight tabular-nums">{value}</div>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </>
  );
  const classes = "group rounded-xl border bg-card p-5 text-card-foreground shadow-xs transition-all";
  return href
    ? <Link href={href} className={cn(classes, "hover:-translate-y-0.5 hover:border-ring/40 hover:shadow-md")}>{body}</Link>
    : <div className={classes}>{body}</div>;
}

export function EmptyBlock({ icon: Icon, title, children, action, className }: { icon: LucideIcon; title: string; children?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <Empty className={cn("border border-dashed bg-card/50", className)}>
      <EmptyHeader>
        <EmptyMedia variant="icon"><Icon /></EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {children && <EmptyDescription>{children}</EmptyDescription>}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}
