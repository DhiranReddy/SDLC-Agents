"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, CircleCheck, TriangleAlert } from "lucide-react";
import { accountApi, passwordProblem } from "@/lib/account-api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { PasswordInput, PasswordStrength } from "../components/password-input";
import { Logo } from "../components/ui";

export default function ResetPasswordPage() {
  const [token, setToken] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const value = new URLSearchParams(window.location.search).get("token");
    setToken(value ?? "");
    // Keep the token out of history and referrers once read.
    if (value) window.history.replaceState(null, "", "/reset-password");
  }, []);

  const issue = passwordProblem(password);
  const mismatch = Boolean(confirm) && confirm !== password;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTouched(true);
    if (!token || issue || confirm !== password) return;
    setBusy(true);
    setError("");
    try {
      await accountApi.resetPassword(token, password);
      setDone(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-8 bg-background px-5 py-12">
      <Logo />
      <Card className="w-full max-w-sm animate-in fade-in slide-in-from-bottom-2 duration-500">
        <CardContent className="px-8 py-6">
          {done ? (
            <div className="flex flex-col items-center text-center" role="status" aria-live="polite">
              <span className="grid size-12 place-items-center rounded-full bg-success-soft text-success">
                <CircleCheck className="size-6" aria-hidden="true" />
              </span>
              <h1 className="mt-5 text-lg font-semibold tracking-[-0.02em] text-foreground">Password updated</h1>
              <p className="mt-2 text-sm text-muted-foreground">For your security we signed you out on every device. Sign in with your new password.</p>
              <Button asChild className="mt-6 w-full">
                <Link href="/login">Sign in <ArrowRight data-icon="inline-end" /></Link>
              </Button>
            </div>
          ) : token === "" ? (
            <div className="flex flex-col items-center text-center">
              <span className="grid size-12 place-items-center rounded-full bg-danger-soft text-destructive">
                <TriangleAlert className="size-6" aria-hidden="true" />
              </span>
              <h1 className="mt-5 text-lg font-semibold tracking-[-0.02em] text-foreground">This link is incomplete</h1>
              <p className="mt-2 text-sm text-muted-foreground" role="alert">Open the reset link from your email again, or request a new one.</p>
              <Button asChild className="mt-6 w-full">
                <Link href="/forgot-password">Request a new link</Link>
              </Button>
            </div>
          ) : (
            <>
              <h1 className="text-lg font-semibold tracking-[-0.02em] text-foreground">Choose a new password</h1>
              <p className="mt-1.5 text-sm text-muted-foreground">You&apos;ll be signed out on other devices once it&apos;s changed.</p>
              {error && (
                <Alert variant="destructive" className="mt-5">
                  <TriangleAlert />
                  <AlertDescription>
                    {error}{" "}
                    {/invalid|expired/i.test(error) && <Link href="/forgot-password" className="font-medium underline underline-offset-4">Request a new link</Link>}
                  </AlertDescription>
                </Alert>
              )}
              <form onSubmit={submit} noValidate className="mt-5">
                <FieldGroup className="gap-4">
                  <Field data-invalid={(touched && Boolean(issue)) || undefined}>
                    <FieldLabel htmlFor="reset-password">New password</FieldLabel>
                    <PasswordInput id="reset-password" autoComplete="new-password" autoFocus value={password} onChange={setPassword} placeholder="At least 8 characters" invalid={touched && Boolean(issue)} />
                    <PasswordStrength password={password} />
                    {touched && issue && <FieldError>{issue}</FieldError>}
                  </Field>
                  <Field data-invalid={(touched && mismatch) || undefined}>
                    <FieldLabel htmlFor="reset-confirm">Confirm password</FieldLabel>
                    <PasswordInput id="reset-confirm" autoComplete="new-password" value={confirm} onChange={setConfirm} placeholder="Repeat the password" invalid={touched && mismatch} />
                    {touched && mismatch && <FieldError>Passwords don&apos;t match.</FieldError>}
                  </Field>
                  <Button className="mt-1 h-10 w-full" type="submit" disabled={busy || token === null || !password || !confirm}>
                    {busy ? <><Spinner /> Updating password…</> : <>Update password <ArrowRight data-icon="inline-end" /></>}
                  </Button>
                </FieldGroup>
              </form>
            </>
          )}
        </CardContent>
      </Card>
      <Button asChild variant="ghost" size="sm" className="text-muted-foreground">
        <Link href="/login"><ArrowLeft /> Back to sign in</Link>
      </Button>
    </main>
  );
}
