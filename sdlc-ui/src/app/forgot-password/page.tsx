"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, MailCheck, TriangleAlert } from "lucide-react";
import { accountApi } from "@/lib/account-api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Logo } from "../components/ui";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setEmail(new URLSearchParams(window.location.search).get("email") ?? "");
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await accountApi.forgotPassword(email.trim());
      setSent(true);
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
          {sent ? (
            <div className="flex flex-col items-center text-center" role="status" aria-live="polite">
              <span className="grid size-12 place-items-center rounded-full bg-success-soft text-success">
                <MailCheck className="size-6" aria-hidden="true" />
              </span>
              <h1 className="mt-5 text-lg font-semibold tracking-[-0.02em] text-foreground">Check your email</h1>
              <p className="mt-2 text-sm text-muted-foreground">
                If an account exists for <span className="font-medium text-foreground">{email.trim()}</span>, we&apos;ve sent a link to reset your password. It expires in 1 hour.
              </p>
              <p className="mt-2 text-xs text-muted-foreground">Didn&apos;t get it? Check your spam folder or try again in a few minutes.</p>
              <Button asChild className="mt-6 w-full">
                <Link href="/login">Back to sign in</Link>
              </Button>
              <Button variant="ghost" size="sm" className="mt-2 text-muted-foreground" onClick={() => setSent(false)}>Use a different email</Button>
            </div>
          ) : (
            <>
              <h1 className="text-lg font-semibold tracking-[-0.02em] text-foreground">Forgot your password?</h1>
              <p className="mt-1.5 text-sm text-muted-foreground">Enter your account email and we&apos;ll send you a link to choose a new one.</p>
              {error && (
                <Alert variant="destructive" className="mt-5">
                  <TriangleAlert />
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
              <form onSubmit={submit} className="mt-5">
                <FieldGroup className="gap-4">
                  <Field>
                    <FieldLabel htmlFor="forgot-email">Email</FieldLabel>
                    <Input id="forgot-email" className="h-9" type="email" autoComplete="email" autoFocus value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@company.com" required />
                    <FieldDescription>Signed up with Google or GitHub? You can use this to add a password too.</FieldDescription>
                  </Field>
                  <Button className="h-10 w-full" type="submit" disabled={busy || !email.trim()}>
                    {busy ? <><Spinner /> Sending link…</> : <>Send reset link <ArrowRight data-icon="inline-end" /></>}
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
