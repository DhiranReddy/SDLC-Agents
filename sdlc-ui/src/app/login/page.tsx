"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowLeft, ArrowUpRight, Quote } from "lucide-react";
import { googleLoginUrl } from "@/lib/api";
import { UiIcon } from "../components/ui-icon";

export default function LoginPage() {
  const [intent, setIntent] = useState<"signin" | "signup">("signin");
  const [error, setError] = useState("");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setIntent(params.get("intent") === "signup" ? "signup" : "signin");
    const message = params.get("error");
    if (message) setError(message.replaceAll("_", " "));
  }, []);

  const heading = intent === "signup" ? "Start your workspace" : "Welcome back";

  return (
    <main className="auth-page">
      <div className="auth-left">
        <Link className="brand auth-brand" href="/"><span className="brand-symbol">s</span><span>SDLC<span className="brand-light">Agent</span></span></Link>
        <div className="auth-story">
          <div className="eyebrow"><span className="eyebrow-dot" /> ENGINEERING, WITH A LITTLE MORE LEVERAGE</div>
          <h1>Good work deserves<br />a <span className="highlight-word">faster first pass.</span></h1>
          <p>Bring your tickets and repositories together. Let the agent investigate, verify, and prepare a change your team can trust.</p>
          <div className="auth-quote"><span><UiIcon icon={Quote} size={22} /></span><div><strong>Human review is not the final step.</strong><small>It is the step that keeps every other step accountable.</small></div></div>
        </div>
        <div className="auth-legal">Your repositories stay yours. Every change is made on a dedicated branch.</div>
      </div>
      <div className="auth-right">
        <div className="auth-form-wrap">
          <div className="mobile-auth-brand"><Link className="brand" href="/"><span className="brand-symbol">s</span><span>SDLC<span className="brand-light">Agent</span></span></Link></div>
          <span className="auth-step">{intent === "signup" ? "GET STARTED" : "YOUR WORKSPACE"}</span>
          <h2>{heading}</h2>
          <p className="auth-subtitle">Continue securely with your Google account.</p>
          {error && <div className="form-alert">{error}. Please try again or contact your workspace administrator.</div>}
          <a className="google-button" href={googleLoginUrl("/workspace")}>
            <span className="google-g" aria-hidden="true">G</span>
            Continue with Google
            <UiIcon icon={ArrowUpRight} size={15} className="button-arrow" />
          </a>
          <p className="auth-terms">New here? Your workspace is created automatically on your first sign-in. By continuing, you agree to your organization&apos;s policies.</p>
          <div className="auth-switch">
            {intent === "signup" ? "Already have a workspace?" : "New to SDLC Agent?"}{" "}
            <button onClick={() => { setIntent(intent === "signup" ? "signin" : "signup"); setError(""); }}>
              {intent === "signup" ? "Sign in" : "Create account"}
            </button>
          </div>
          <Link className="back-home" href="/"><UiIcon icon={ArrowLeft} size={13} /> Back to product overview</Link>
        </div>
      </div>
    </main>
  );
}
