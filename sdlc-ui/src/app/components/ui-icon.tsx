import type { LucideIcon } from "lucide-react";
import { CircleCheck, CircleMinus, CircleX, LoaderCircle } from "lucide-react";

type UiIconProps = {
  icon: LucideIcon;
  size?: number;
  className?: string;
};

export function UiIcon({ icon: Icon, size = 16, className }: UiIconProps) {
  return (
    <Icon
      aria-hidden="true"
      className={className}
      focusable="false"
      size={size}
      strokeWidth={1.75}
    />
  );
}

export function RunStatusIcon({ status, size = 15 }: { status: string; size?: number }) {
  if (status === "ready_for_test" || status === "pr_raised" || status === "merged") {
    return <UiIcon icon={CircleCheck} size={size} />;
  }
  if (status === "failed") return <UiIcon icon={CircleX} size={size} />;
  if (status === "cancelled" || status === "closed") {
    return <UiIcon icon={CircleMinus} size={size} />;
  }
  return <UiIcon icon={LoaderCircle} size={size} className="icon-spin" />;
}
