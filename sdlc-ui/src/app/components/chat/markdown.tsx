import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const runPath = /^\/runs\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/?$/i;

function localRunPath(href: string | undefined): string | null {
  if (!href) return null;
  if (runPath.test(href)) return href;
  if (typeof window === "undefined" || !URL.canParse(href)) return null;
  const url = new URL(href);
  return url.origin === window.location.origin && runPath.test(url.pathname) && !url.search && !url.hash ? url.pathname : null;
}

const components: Components = {
  p: ({ className, ...props }) => <p className={cn("leading-relaxed [&:not(:first-child)]:mt-3", className)} {...props} />,
  a: ({ className, href, ...props }) => {
    const path = localRunPath(href);
    return path
      ? <Button asChild variant="outline" size="sm"><Link href={path}>View fix run <ArrowUpRight /></Link></Button>
      : <a href={href} className={cn("font-medium underline decoration-muted-foreground/40 underline-offset-4 hover:decoration-foreground", className)} target="_blank" rel="noreferrer" {...props} />;
  },
  strong: ({ className, ...props }) => <strong className={cn("font-semibold text-foreground", className)} {...props} />,
  ul: ({ className, ...props }) => <ul className={cn("mt-3 ml-5 list-disc space-y-1 marker:text-muted-foreground", className)} {...props} />,
  ol: ({ className, ...props }) => <ol className={cn("mt-3 ml-5 list-decimal space-y-1 marker:text-muted-foreground", className)} {...props} />,
  li: ({ className, ...props }) => <li className={cn("pl-1 leading-relaxed", className)} {...props} />,
  h1: ({ className, ...props }) => <h3 className={cn("mt-4 text-base font-semibold first:mt-0", className)} {...props} />,
  h2: ({ className, ...props }) => <h3 className={cn("mt-4 text-base font-semibold first:mt-0", className)} {...props} />,
  h3: ({ className, ...props }) => <h4 className={cn("mt-4 text-sm font-semibold first:mt-0", className)} {...props} />,
  blockquote: ({ className, ...props }) => <blockquote className={cn("mt-3 border-l-2 pl-3 text-muted-foreground", className)} {...props} />,
  hr: () => <hr className="my-4" />,
  code: ({ className, children, ...props }) => {
    const block = /language-/.test(className ?? "") || String(children).includes("\n");
    return block
      ? <code className={cn("font-mono text-[13px]", className)} {...props}>{children}</code>
      : <code className="rounded-md border bg-muted px-1.5 py-0.5 font-mono text-[0.85em]" {...props}>{children}</code>;
  },
  pre: ({ className, ...props }) => <pre className={cn("mt-3 overflow-x-auto rounded-lg bg-[#0f1415] p-3.5 text-[#d8e2e4] dark:border", className)} {...props} />,
  table: ({ className, ...props }) => <div className="mt-3 overflow-x-auto rounded-lg border"><table className={cn("w-full text-sm", className)} {...props} /></div>,
  th: ({ className, ...props }) => <th className={cn("border-b bg-muted/50 px-3 py-2 text-left font-medium", className)} {...props} />,
  td: ({ className, ...props }) => <td className={cn("border-b px-3 py-2 align-top last:border-0", className)} {...props} />,
};

export function Markdown({ children, className }: { children: string; className?: string }) {
  return (
    <div className={cn("text-[15px] text-foreground/90 [overflow-wrap:anywhere]", className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{children}</ReactMarkdown>
    </div>
  );
}
