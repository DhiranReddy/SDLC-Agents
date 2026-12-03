"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, Eye, EyeOff, FolderGit2, LockKeyhole, ShieldCheck, Sparkles, TriangleAlert } from "lucide-react";
import { api, githubLoginUrl, googleLoginUrl, type AuthProviders } from "@/lib/api";
import { safeRedirectPath } from "@/lib/redirect";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel, FieldSeparator } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { GitHubMark, GoogleMark } from "../components/brand-marks";
import { Logo } from "../components/ui";

type Mode = "signin" | "signup";

function passwordProblem(password: string): string | null {
  if (password.length < 8) return "Use at least 8 characters.";
  if (!/[A-Za-z]/.test(password) || !/[^A-Za-z]/.test(password)) return "Mix letters with numbers or symbols.";
  return null;
}

function passwordStrength(password: string): 0 | 1 | 2 | 3 {
  if (!password) return 0;
  let score = 0;
  if (password.length >= 8) score++;
  if (password.length >= 12) score++;
  if (/[A-Za-z]/.test(password) && /\d/.test(password) && /[^A-Za-z0-9]/.test(password)) score++;
  return Math.min(3, Math.max(1, score)) as 1 | 2 | 3;
}

const strengthLabel = ["", "Weak", "Good", "Strong"] as const;
const strengthBar = ["", "bg-destructive", "bg-warning", "bg-success"] as const;
const strengthText = ["", "text-destructive", "text-warning", "text-success"] as const;

const benefits = [
  { icon: FolderGit2, title: "Public and private repositories", body: "Sign in with GitHub and pick a repository in seconds." },
  { icon: ShieldCheck, title: "You stay in control", body: "The agent never merges. Every change lands on a separate branch." },
  { icon: LockKeyhole, title: "Credentials stay encrypted", body: "Tokens are encrypted at rest and never reach the sandbox." },
];

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("signin");
  const [providers, setProviders] = useState<AuthProviders | null>(null);
  const [providerLoadError, setProviderLoadError] = useState(false);
  const [loadingProviders, setLoadingProviders] = useState(true);
  const [redirectTo, setRedirectTo] = useState("/chat");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState<"" | "form" | "google" | "github" | "dev">("");
  const [error, setError] = useState("");
  const [touched, setTouched] = useState(false);

  const loadProviders = useCallback(async () => {
    setLoadingProviders(true);
    setProviderLoadError(false);
    try {
      setProviders(await api.providers());
    } catch {
      setProviders(null);
      setProviderLoadError(true);
    } finally {
      setLoadingProviders(false);
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setMode(params.get("intent") === "signup" ? "signup" : "signin");
    setRedirectTo(safeRedirectPath(params.get("redirect_to")) ?? "/chat");
    const message = params.get("error");
    if (message) setError(humanizeError(message));
    void loadProviders();
  }, [loadProviders]);

  function switchMode(next: Mode) {
    setMode(next);
    setError("");
    setTouched(false);
    const url = new URL(window.location.href);
    url.searchParams.set("intent", next);
    url.searchParams.delete("error");
    window.history.replaceState(null, "", url);
  }

  const isSignup = mode === "signup";
  const passwordIssue = isSignup ? passwordProblem(password) : null;
  const strength = passwordStrength(password);
  const nameInvalid = touched && !name.trim();
  const passwordInvalid = touched && Boolean(passwordIssue);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTouched(true);
    if (isSignup && (passwordIssue || !name.trim())) return;
    setBusy("form");
    setError("");
    try {
      if (isSignup) {
        await api.signUp({ name: name.trim(), email: email.trim(), password });
        router.replace(redirectTo.startsWith("/invite") ? redirectTo : "/onboarding");
      } else {
        await api.signIn({ email: email.trim(), password });
        const progress = await api.onboarding();
        router.replace(redirectTo === "/chat" && progress.step !== "complete" ? "/onboarding" : redirectTo);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setBusy("");
    }
  }

  async function devSignIn() {
    setBusy("dev");
    setError("");
    try {
      await api.devSignIn(email.trim() || "dev@example.com");
      const progress = await api.onboarding();
      router.replace(redirectTo === "/chat" && progress.step !== "complete" ? "/onboarding" : redirectTo);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setBusy("");
    }
  }

  // After an OAuth sign-up the callback sends new users to onboarding; returning users go back where they were.
  // New OAuth users go to onboarding, unless they are accepting an invitation to an existing workspace.
  const oauthTarget = isSignup && !redirectTo.startsWith("/invite") ? "/onboarding" : redirectTo;

  return (
    <main className="grid min-h-svh bg-background md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <aside className="relative hidden flex-col justify-between overflow-hidden border-r bg-gradient-to-br from-muted via-muted to-secondary p-10 md:flex lg:p-14">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.35] [background-image:radial-gradient(circle_at_1px_1px,var(--border)_1px,transparent_0)] [background-size:22px_22px] [mask-image:linear-gradient(to_bottom,black,transparent_75%)]"
        />
        <div className="relative"><Logo /></div>
        <div className="relative max-w-md animate-fade-up">
          <p className="flex items-center gap-2 text-[11px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
            <span className="size-1.5 rounded-full bg-brand-accent" /> From request to tested branch
          </p>
          <h1 className="mt-5 text-4xl leading-[1.08] font-semibold tracking-[-0.035em] text-balance text-foreground lg:text-[2.75rem]">
            Good work deserves<br />a <span className="text-brand-accent">faster first pass.</span>
          </h1>
          <p className="mt-5 text-[15px] leading-relaxed text-muted-foreground">
            Describe a bug, feature or enhancement. The agent investigates, makes a focused change on its own branch, and runs your checks. Tickets are optional; you decide what ships.
          </p>
          <ul className="mt-9 space-y-5">
            {benefits.map(({ icon: Icon, title, body }) => (
              <li className="flex gap-3.5" key={title}>
                <span className="grid size-9 shrink-0 place-items-center rounded-lg border bg-card text-foreground shadow-xs">
                  <Icon className="size-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">{title}</p>
                  <p className="mt-0.5 text-sm text-muted-foreground">{body}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-muted-foreground">© {new Date().getFullYear()} SDLC Agent · Your code stays yours.</p>
      </aside>

      <div className="flex items-center justify-center px-5 py-10 sm:px-8">
        <div className="w-full max-w-[400px] animate-in fade-in slide-in-from-bottom-2 duration-500">
          <div className="mb-8 md:hidden"><Logo /></div>

          <Tabs value={mode} onValueChange={(value) => switchMode(value as Mode)} className="gap-0">
            <TabsList className="grid h-9! w-full grid-cols-2" aria-label="Choose sign in or create account">
              <TabsTrigger value="signin" className="text-foreground/70">Sign in</TabsTrigger>
              <TabsTrigger value="signup" className="text-foreground/70">Create account</TabsTrigger>
            </TabsList>
            <TabsContent value={mode} className="text-base">

          <div className="mt-8">
            <h2 className="text-2xl font-semibold tracking-[-0.025em] text-foreground">{isSignup ? "Create your workspace" : "Welcome back"}</h2>
            <p className="mt-1.5 text-sm text-muted-foreground">{isSignup ? "Start free in under a minute. No credit card needed." : "Sign in to continue to your workspace."}</p>
          </div>

          {error && (
            <Alert variant="destructive" className="mt-6">
              <TriangleAlert />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {providerLoadError && (
            <Alert variant="destructive" className="mt-6">
              <TriangleAlert />
              <AlertDescription className="flex items-center justify-between gap-3">
                <span>Could not reach the API to load sign-in options. Check that the backend is running.</span>
                <Button type="button" variant="outline" size="sm" disabled={loadingProviders} onClick={() => void loadProviders()}>
                  Retry
                </Button>
              </AlertDescription>
            </Alert>
          )}

          <div className="mt-6 grid gap-2.5">
            <SocialButton
              provider="github"
              label={isSignup ? "Sign up with GitHub" : "Continue with GitHub"}
              available={providers?.github}
              loading={busy === "github"}
              disabled={Boolean(busy)}
              href={githubLoginUrl(oauthTarget)}
              onStart={() => setBusy("github")}
            />
            <SocialButton
              provider="google"
              label={isSignup ? "Sign up with Google" : "Continue with Google"}
              available={providers?.google}
              loading={busy === "google"}
              disabled={Boolean(busy)}
              href={googleLoginUrl(oauthTarget)}
              onStart={() => setBusy("google")}
            />
          </div>
          {isSignup && providers?.github && (
            <p className="mt-3 flex items-start gap-1.5 text-xs text-muted-foreground">
              <Sparkles className="mt-px size-3.5 shrink-0 text-brand-accent" aria-hidden="true" />
              GitHub sign-up also connects your repositories, so onboarding is one click.
            </p>
          )}

          <FieldSeparator className="my-6 text-xs">or with email</FieldSeparator>

          <form onSubmit={submit} noValidate>
            <FieldGroup className="gap-4">
              {isSignup && (
                <Field data-invalid={nameInvalid || undefined}>
                  <FieldLabel htmlFor="auth-name">Full name</FieldLabel>
                  <Input id="auth-name" className="h-9" autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Ada Lovelace" required aria-invalid={nameInvalid} />
                  {nameInvalid && <FieldError>Enter your name.</FieldError>}
                </Field>
              )}
              <Field>
                <FieldLabel htmlFor="auth-email">Work email</FieldLabel>
                <Input id="auth-email" className="h-9" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@company.com" required />
              </Field>
              <Field data-invalid={passwordInvalid || undefined}>
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel htmlFor="auth-password">Password</FieldLabel>
                  {!isSignup && (
                    <Link
                      href={email.trim() ? `/forgot-password?email=${encodeURIComponent(email.trim())}` : "/forgot-password"}
                      className="text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:underline focus-visible:outline-none"
                    >
                      Forgot password?
                    </Link>
                  )}
                </div>
                <InputGroup className="h-9">
                  <InputGroupInput
                    id="auth-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete={isSignup ? "new-password" : "current-password"}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder={isSignup ? "At least 8 characters" : "Your password"}
                    required
                    aria-invalid={passwordInvalid}
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton size="icon-xs" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? "Hide password" : "Show password"}>
                      {showPassword ? <EyeOff /> : <Eye />}
                    </InputGroupButton>
                  </InputGroupAddon>
                </InputGroup>
                {isSignup && password && (
                  <div className="flex items-center gap-3" aria-live="polite">
                    <div className="grid flex-1 grid-cols-3 gap-1.5">
                      {[1, 2, 3].map((level) => (
                        <span key={level} className={cn("h-1 rounded-full bg-muted transition-colors duration-300", strength >= level && strengthBar[strength])} />
                      ))}
                    </div>
                    <span className={cn("w-12 text-right text-xs font-medium", strengthText[strength])}>{strengthLabel[strength]}</span>
                  </div>
                )}
                {isSignup && touched && passwordIssue && <FieldError>{passwordIssue}</FieldError>}
              </Field>
              <Button className="mt-1 h-10 w-full" type="submit" disabled={Boolean(busy) || !email.trim() || !password}>
                {busy === "form" ? (
                  <><Spinner /> {isSignup ? "Creating account…" : "Signing in…"}</>
                ) : (
                  <>{isSignup ? "Create account" : "Sign in"} <ArrowRight data-icon="inline-end" /></>
                )}
              </Button>
            </FieldGroup>
          </form>

          {providers?.dev_login && (
            <Button type="button" variant="outline" className="mt-3 w-full border-dashed text-muted-foreground" disabled={Boolean(busy)} onClick={() => void devSignIn()}>
              {busy === "dev" ? <><Spinner /> Signing in…</> : "Development: continue without a password"}
            </Button>
          )}

          <p className="mt-6 text-xs leading-relaxed text-muted-foreground">
            {isSignup
              ? "By creating an account you agree to your organization's acceptable use policies. Signing up with GitHub or Google verifies your email and gives you one-click sign-in."
              : "Signed up with Google or GitHub? Use the same button again — no password needed."}
          </p>

          <p className="mt-6 text-center text-sm text-muted-foreground">
            {isSignup ? "Already have an account?" : "New to SDLC Agent?"}{" "}
            <button type="button" className="font-medium text-foreground underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-none" onClick={() => switchMode(isSignup ? "signin" : "signup")}>
              {isSignup ? "Sign in" : "Create an account"}
            </button>
          </p>
          <div className="mt-8 flex justify-center">
            <Button asChild variant="ghost" size="sm" className="text-muted-foreground">
              <Link href="/"><ArrowLeft /> Back to product overview</Link>
            </Button>
          </div>
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </main>
  );
}

function SocialButton({ provider, label, available, loading, disabled, href, onStart }: {
  provider: "google" | "github";
  label: string;
  available: boolean | undefined;
  loading: boolean;
  disabled: boolean;
  href: string;
  onStart: () => void;
}) {
  const mark = provider === "google" ? <GoogleMark width={16} height={16} /> : <GitHubMark width={16} height={16} />;
  const variant = provider === "github" ? "default" : "outline";
  if (available === false) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            aria-disabled="true"
            className={cn(
              "flex h-10 w-full cursor-not-allowed items-center gap-2.5 rounded-lg border px-3.5 text-sm font-medium opacity-60 outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
              provider === "github" ? "border-transparent bg-primary text-primary-foreground" : "bg-background text-foreground",
            )}
          >
            {mark}
            <span className="flex-1 truncate text-left">{label}</span>
            <Badge variant="secondary" className="text-[10px]">Not configured</Badge>
          </span>
        </TooltipTrigger>
        <TooltipContent>{provider === "google" ? "Google" : "GitHub"} sign-in has not been configured by your administrator</TooltipContent>
      </Tooltip>
    );
  }
  return (
    <Button asChild variant={variant} className={cn("h-10 w-full justify-center gap-2.5", disabled && !loading && "opacity-60")}>
      <a
        href={href}
        aria-disabled={disabled || available === undefined}
        onClick={(event) => {
          if (disabled || available === undefined) {
            event.preventDefault();
            return;
          }
          onStart();
        }}
      >
        {loading ? <Spinner /> : mark}
        <span>{label}</span>
      </a>
    </Button>
  );
}

function humanizeError(message: string): string {
  const known: Record<string, string> = {
    access_denied: "Sign-in was cancelled.",
    sign_in_failed: "We couldn't sign you in. Please try again.",
  };
  return known[message] ?? (/\s/.test(message) ? message : message.replaceAll("_", " "));
}
