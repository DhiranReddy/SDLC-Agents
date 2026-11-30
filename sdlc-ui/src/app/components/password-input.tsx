"use client";

import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { passwordStrength } from "@/lib/account-api";
import { cn } from "@/lib/utils";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";

const strengthLabel = ["", "Weak", "Good", "Strong"] as const;
const strengthBar = ["", "bg-destructive", "bg-warning", "bg-success"] as const;
const strengthText = ["", "text-destructive", "text-warning", "text-success"] as const;

export function PasswordInput({ id, value, onChange, autoComplete, placeholder, invalid, autoFocus }: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: "new-password" | "current-password";
  placeholder?: string;
  invalid?: boolean;
  autoFocus?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <InputGroup className="h-9">
      <InputGroupInput
        id={id}
        type={visible ? "text" : "password"}
        autoComplete={autoComplete}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        required
        autoFocus={autoFocus}
        aria-invalid={invalid}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupButton size="icon-xs" onClick={() => setVisible((current) => !current)} aria-label={visible ? "Hide password" : "Show password"}>
          {visible ? <EyeOff /> : <Eye />}
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}

export function PasswordStrength({ password }: { password: string }) {
  const strength = passwordStrength(password);
  if (!password) return null;
  return (
    <div className="flex items-center gap-3" aria-live="polite">
      <div className="grid flex-1 grid-cols-3 gap-1.5">
        {[1, 2, 3].map((level) => (
          <span key={level} className={cn("h-1 rounded-full bg-muted transition-colors duration-300", strength >= level && strengthBar[strength])} />
        ))}
      </div>
      <span className={cn("w-12 text-right text-xs font-medium", strengthText[strength])}>{strengthLabel[strength]}</span>
    </div>
  );
}
