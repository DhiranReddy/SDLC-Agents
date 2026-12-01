"use client";

import { Spinner } from "@/components/ui/spinner";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { roleLabel, roles, type Role } from "@/lib/team-api";
import { cn } from "@/lib/utils";

/** Picks one of the three team roles; each option explains what the role can do. */
export function RoleSelect({ value, onChange, id, size = "default", className, disabled, busy, label }: {
  value: Role;
  onChange: (role: Role) => void;
  id?: string;
  size?: "sm" | "default";
  className?: string;
  disabled?: boolean;
  busy?: boolean;
  label?: string;
}) {
  return (
    <Select value={value} onValueChange={(next) => onChange(next as Role)} disabled={disabled}>
      <SelectTrigger id={id} size={size} className={cn("w-full", className)} aria-label={label}>
        {busy ? <Spinner /> : null}
        <SelectValue>{roleLabel(value)}</SelectValue>
      </SelectTrigger>
      <SelectContent position="popper" className="w-80 max-w-[calc(100vw-2rem)]">
        {roles.map((role) => (
          <SelectItem key={role.id} value={role.id} className="items-start py-2">
            <span className="grid gap-0.5 whitespace-normal">
              <span className="font-medium">{role.label}</span>
              <span className="text-xs leading-snug text-muted-foreground">{role.description}</span>
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
