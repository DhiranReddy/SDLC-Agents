import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Page } from "./ui";

/* Route-level loading skeletons that mirror each page's layout, so content settles in place instead of jumping. */

function Busy({ label }: { label: string }) {
  return <span className="sr-only" role="status">{label}</span>;
}

export function PageHeaderSkeleton({ action = true }: { action?: boolean }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="space-y-2.5">
        <Skeleton className="h-3 w-28" />
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      {action && <Skeleton className="h-9 w-36" />}
    </div>
  );
}

export function GenericPageSkeleton() {
  return (
    <Page>
      <Busy label="Loading" />
      <PageHeaderSkeleton />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((key) => <Skeleton key={key} className="h-[126px] rounded-xl" />)}
      </div>
      <Skeleton className="h-72 rounded-xl" />
    </Page>
  );
}

export function RunListSkeleton() {
  return (
    <Page>
      <Busy label="Loading fix runs" />
      <PageHeaderSkeleton />
      <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        <Skeleton className="h-9 w-80 max-w-full" />
        <Skeleton className="h-9 w-full xl:max-w-72" />
      </div>
      <Card className="gap-0 py-0">
        <ul className="divide-y">
          {[0, 1, 2, 3, 4, 5].map((key) => (
            <li key={key} className="flex items-center gap-3 px-4 py-3.5">
              <Skeleton className="size-9 rounded-lg" />
              <span className="flex-1 space-y-2">
                <Skeleton className="h-3.5 w-2/3" />
                <Skeleton className="h-3 w-1/3" />
              </span>
              <Skeleton className="hidden h-5 w-24 rounded-full sm:block" />
              <Skeleton className="h-3 w-10" />
            </li>
          ))}
        </ul>
      </Card>
    </Page>
  );
}

export function RunDetailSkeleton() {
  return (
    <Page>
      <Busy label="Loading run details" />
      <Skeleton className="h-4 w-28" />
      <div className="space-y-3">
        <Skeleton className="h-3 w-40" />
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-6 w-64" />
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <div className="space-y-6"><Skeleton className="h-48 rounded-xl" /><Skeleton className="h-40 rounded-xl" /></div>
        <div className="space-y-6"><Skeleton className="h-64 rounded-xl" /><Skeleton className="h-40 rounded-xl" /></div>
      </div>
    </Page>
  );
}

export function ProjectGridSkeleton() {
  return (
    <Page>
      <Busy label="Loading projects" />
      <PageHeaderSkeleton />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {[0, 1, 2].map((key) => (
          <Card key={key} className="gap-4 px-6">
            <div className="flex items-start gap-3">
              <Skeleton className="size-9 rounded-lg" />
              <div className="flex-1 space-y-2"><Skeleton className="h-4 w-2/3" /><Skeleton className="h-3 w-1/2" /></div>
            </div>
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-4/5" />
            <div className="flex gap-2"><Skeleton className="h-5 w-16 rounded-full" /><Skeleton className="h-5 w-20 rounded-full" /></div>
          </Card>
        ))}
      </div>
    </Page>
  );
}

export function UsageSkeleton() {
  return (
    <Page>
      <Busy label="Loading usage" />
      <PageHeaderSkeleton />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((key) => <Skeleton key={key} className="h-[126px] rounded-xl" />)}
        <Skeleton className="h-72 rounded-xl sm:col-span-2 xl:col-span-4" />
      </div>
    </Page>
  );
}

export function TeamSkeleton() {
  return (
    <Page>
      <Busy label="Loading team" />
      <PageHeaderSkeleton />
      <Skeleton className="h-9 w-56" />
      <Card className="gap-0 py-0">
        <div className="space-y-2 border-b px-6 py-4"><Skeleton className="h-4 w-28" /><Skeleton className="h-3 w-36" /></div>
        <div className="space-y-3 p-6">
          {[0, 1, 2].map((key) => <Skeleton key={key} className="h-10 w-full" />)}
        </div>
      </Card>
    </Page>
  );
}

export function ChatSkeleton() {
  return (
    <div className="grid h-[calc(100svh-3.5rem)] min-h-[560px] grid-cols-1 md:grid-cols-[264px_minmax(0,1fr)]" aria-busy="true">
      <Busy label="Loading chat" />
      <aside className="hidden min-h-0 flex-col border-r bg-muted/30 md:flex">
        <div className="space-y-3 p-3 pt-4">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
        <div className="flex flex-col gap-0.5 px-2">
          {[0, 1, 2, 3, 4].map((key) => <Skeleton key={key} className="mx-1 my-1 h-11 rounded-lg" />)}
        </div>
      </aside>
      <section className="flex min-h-0 min-w-0 flex-col items-center justify-center gap-6 px-5">
        <Skeleton className="h-8 w-72 max-w-full" />
        <Skeleton className="h-4 w-96 max-w-full" />
        <Skeleton className="h-32 w-full max-w-3xl rounded-2xl" />
      </section>
    </div>
  );
}
