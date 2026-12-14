"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, type FormEvent } from "react";

import { useAuth } from "@/hooks/use-auth";

function safeRedirectTarget(rawNext: string | null): string {
  if (!rawNext || !rawNext.startsWith("/") || rawNext.startsWith("//") || rawNext === "/login") {
    return "/movements/receive";
  }
  return rawNext;
}

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { status, login } = useAuth();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const redirectTarget = safeRedirectTarget(searchParams.get("next"));

  useEffect(() => {
    if (status === "authenticated") {
      router.replace(redirectTarget);
    }
  }, [status, redirectTarget, router]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);
    setIsSubmitting(true);

    const result = await login(email.trim(), password);
    if (result.ok) {
      router.replace(redirectTarget);
      return;
    }

    setErrorMessage(result.message);
    setIsSubmitting(false);
  };

  return (
    <div className="w-full max-w-md rounded-xl border border-border bg-background p-6 shadow-xs sm:p-8">
      <div className="flex items-center gap-3">
        <span
          className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-primary text-sm font-bold tracking-wider text-primary-foreground"
          aria-hidden="true"
        >
          IMS
        </span>
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            Sign in to IMS
          </h1>
          <p className="text-xs text-slate-500">Inventory Management System · Lean v1</p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="mt-6 space-y-4">
        <div>
          <label htmlFor="email" className="block text-sm font-medium text-slate-700">
            Email address
          </label>
          <input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="manager@ims.local"
            className="mt-1.5 block w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-slate-400 focus:border-primary focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="password" className="block text-sm font-medium text-slate-700">
            Password
          </label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Enter your password"
            className="mt-1.5 block w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-slate-400 focus:border-primary focus:outline-none"
          />
        </div>

        {errorMessage && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-danger"
          >
            {errorMessage}
          </div>
        )}

        <button
          type="submit"
          disabled={isSubmitting || status === "loading"}
          className="w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isSubmitting ? "Signing in..." : "Sign in"}
        </button>
      </form>

      <div className="mt-6 border-t border-border pt-4 text-center text-xs text-slate-500">
        <Link href="/" className="font-medium text-slate-700 underline hover:text-foreground">
          View System Status
        </Link>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="w-full max-w-md rounded-xl border border-border bg-background p-8 shadow-xs">
          <div className="h-6 w-36 animate-pulse rounded bg-slate-200" />
          <div className="mt-6 h-32 animate-pulse rounded bg-slate-100" />
        </div>
      }
    >
      <LoginForm />
    </Suspense>
  );
}
