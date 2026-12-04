import type { RunDiff } from "@/lib/api";
import { cn } from "@/lib/utils";

export type DiffFile = NonNullable<RunDiff["diff"]>["files"][number];

export function DiffLines({ file, className }: { file: DiffFile; className?: string }) {
  return (
    <div className={cn("max-h-[32rem] overflow-auto border-t", className)} tabIndex={0} role="region" aria-label={`Diff for ${file.path}`}>
      <table className="w-full border-collapse font-mono text-xs" aria-label={`Changed lines in ${file.path}`}>
        <thead className="sr-only"><tr><th>Old line</th><th>New line</th><th>Change</th><th>Code</th></tr></thead>
        <tbody>
          {file.lines.map((line, index) => (
            <tr key={index} className={cn(
              line.kind === "added" && "bg-success/10",
              line.kind === "removed" && "bg-destructive/10",
              line.kind === "hunk" && "bg-muted text-muted-foreground",
            )}>
              <td className="w-10 select-none px-2 text-right align-top text-muted-foreground">{line.old_line}</td>
              <td className="w-10 select-none px-2 text-right align-top text-muted-foreground">{line.new_line}</td>
              <td className="w-5 select-none px-1 align-top"><span className="sr-only">{line.kind}</span>{line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " "}</td>
              <td className="px-2 align-top whitespace-pre">{line.text}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
