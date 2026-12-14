"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

import { useAuth } from "@/hooks/use-auth";
import type { UserRole } from "@/lib/api/client";

interface NavItem {
  href: string;
  label: string;
  shortLabel: string;
  managerOnly?: boolean;
}

const NAV_ITEMS: readonly NavItem[] = [
  { href: "/", label: "System Status", shortLabel: "Status" },
  { href: "/movements/receive", label: "Receive Stock", shortLabel: "Receive" },
  { href: "/movements/deduct", label: "Deduct Stock", shortLabel: "Deduct" },
  {
    href: "/movements/adjust",
    label: "Adjust Stock",
    shortLabel: "Adjust",
    managerOnly: true,
  },
  { href: "/movements/transfer", label: "Transfer Stock", shortLabel: "Transfer" },
];

function roleBadgeClass(role: UserRole): string {
  switch (role) {
    case "ADMIN":
      return "border-slate-900 bg-slate-900 text-white";
    case "MANAGER":
      return "border-sky-200 bg-sky-50 text-sky-800";
    case "STAFF":
      return "border-slate-200 bg-slate-100 text-slate-700";
  }
}

interface AppShellProps {
  children: ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { status, user, canManageStock, logout } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  const isAuthPage = pathname === "/login";

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [pathname]);

  if (isAuthPage) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-muted px-4 py-10">
        {children}
      </div>
    );
  }

  const visibleNavItems = NAV_ITEMS.filter((item) => !item.managerOnly || canManageStock);

  const handleLogout = async () => {
    setIsLoggingOut(true);
    try {
      await logout();
      router.push("/login");
    } finally {
      setIsLoggingOut(false);
    }
  };

  return (
    <div className="flex min-h-screen bg-muted text-foreground">
      {/* Desktop Left Sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-border bg-background lg:flex">
        <div className="flex items-center gap-3 border-b border-border px-5 py-4">
          <span
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-xs font-bold tracking-wider text-primary-foreground"
            aria-hidden="true"
          >
            IMS
          </span>
          <div>
            <p className="text-sm font-semibold leading-tight text-foreground">
              Inventory System
            </p>
            <p className="text-xs text-slate-500">Lean v1 · Ledger</p>
          </div>
        </div>

        <nav aria-label="Primary" className="flex-1 space-y-1 px-3 py-4">
          {visibleNavItems.map((item) => {
            const active = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                  active
                    ? "bg-primary text-primary-foreground"
                    : "text-slate-700 hover:bg-muted hover:text-foreground"
                }`}
              >
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-border p-4">
          {status === "authenticated" && user ? (
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-foreground">
                    {user.full_name}
                  </p>
                  <p className="truncate text-xs text-slate-500">{user.email}</p>
                </div>
                <span
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${roleBadgeClass(user.role)}`}
                >
                  {user.role}
                </span>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                disabled={isLoggingOut}
                className="w-full rounded-lg border border-border bg-muted px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-200/70 disabled:opacity-50"
              >
                {isLoggingOut ? "Signing out..." : "Sign out"}
              </button>
            </div>
          ) : status === "loading" ? (
            <div className="h-9 animate-pulse rounded-lg bg-slate-200" />
          ) : (
            <Link
              href="/login"
              className="block w-full rounded-lg bg-primary px-3 py-2 text-center text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              Sign in
            </Link>
          )}
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile Top Header */}
        <header className="sticky top-0 z-20 border-b border-border bg-background lg:hidden">
          <div className="flex items-center justify-between px-4 py-3">
            <Link href="/" className="flex items-center gap-2.5">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-primary text-xs font-bold tracking-wider text-primary-foreground">
                IMS
              </span>
              <span className="text-sm font-semibold text-foreground">Inventory System</span>
            </Link>

            <div className="flex items-center gap-2">
              {status === "authenticated" && user && (
                <span
                  className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${roleBadgeClass(user.role)}`}
                >
                  {user.role}
                </span>
              )}
              <button
                type="button"
                aria-expanded={mobileMenuOpen}
                aria-label="Toggle navigation menu"
                onClick={() => setMobileMenuOpen((prev) => !prev)}
                className="rounded-lg border border-border bg-muted px-3 py-1.5 text-xs font-medium text-foreground"
              >
                {mobileMenuOpen ? "Close" : "Menu"}
              </button>
            </div>
          </div>

          {mobileMenuOpen && (
            <div className="border-t border-border bg-background px-4 py-3">
              <nav aria-label="Mobile menu" className="space-y-1">
                {visibleNavItems.map((item) => {
                  const active = pathname === item.href;
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      className={`block rounded-lg px-3 py-2 text-sm font-medium ${
                        active
                          ? "bg-primary text-primary-foreground"
                          : "text-slate-700 hover:bg-muted"
                      }`}
                    >
                      {item.label}
                    </Link>
                  );
                })}
              </nav>
              <div className="mt-3 border-t border-border pt-3">
                {status === "authenticated" && user ? (
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-foreground">
                        {user.full_name}
                      </p>
                      <p className="truncate text-xs text-slate-500">{user.email}</p>
                    </div>
                    <button
                      type="button"
                      onClick={handleLogout}
                      disabled={isLoggingOut}
                      className="rounded-lg border border-border bg-muted px-3 py-1.5 text-xs font-medium text-slate-700"
                    >
                      {isLoggingOut ? "Signing out..." : "Sign out"}
                    </button>
                  </div>
                ) : (
                  <Link
                    href="/login"
                    className="block w-full rounded-lg bg-primary px-3 py-2 text-center text-xs font-medium text-primary-foreground"
                  >
                    Sign in
                  </Link>
                )}
              </div>
            </div>
          )}
        </header>

        <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 pb-24 sm:px-6 lg:px-8 lg:py-8 lg:pb-8">
          {children}
        </main>

        {/* Mobile Bottom Quick-Action Bar */}
        <nav
          aria-label="Quick actions"
          className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-background/95 backdrop-blur-xs lg:hidden"
        >
          <div className="grid grid-flow-col auto-cols-fr">
            {visibleNavItems.map((item) => {
              const active = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`flex flex-col items-center justify-center px-1 py-2.5 text-[11px] font-medium ${
                    active ? "bg-muted font-semibold text-primary" : "text-slate-600"
                  }`}
                >
                  {item.shortLabel}
                </Link>
              );
            })}
          </div>
        </nav>
      </div>
    </div>
  );
}

interface RequireAuthProps {
  children: ReactNode;
  allowedRoles?: readonly UserRole[];
}

export function RequireAuth({ children, allowedRoles }: RequireAuthProps) {
  const router = useRouter();
  const pathname = usePathname();
  const { status, user } = useAuth();

  useEffect(() => {
    if (status === "unauthenticated") {
      const next = pathname && pathname !== "/login" ? `?next=${encodeURIComponent(pathname)}` : "";
      router.replace(`/login${next}`);
    }
  }, [status, pathname, router]);

  if (status === "loading" || status === "unauthenticated") {
    return (
      <div className="rounded-xl border border-border bg-background p-6 shadow-xs">
        <div className="h-5 w-40 animate-pulse rounded bg-slate-200" />
        <div className="mt-4 h-24 animate-pulse rounded bg-slate-100" />
      </div>
    );
  }

  if (allowedRoles && user && !allowedRoles.includes(user.role)) {
    return (
      <section
        role="alert"
        className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-danger"
      >
        <h1 className="text-lg font-semibold">Access Restricted</h1>
        <p className="mt-1 text-red-800">
          Your current role (<span className="font-mono font-semibold">{user.role}</span>) does not
          have permission to access this screen.
        </p>
        <Link
          href="/movements/receive"
          className="mt-4 inline-flex rounded-lg bg-primary px-4 py-2 text-xs font-medium text-primary-foreground"
        >
          Go to Receive Stock
        </Link>
      </section>
    );
  }

  return <>{children}</>;
}
