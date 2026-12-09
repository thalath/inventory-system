import type { Metadata } from "next";
import type { ReactNode } from "react";

import "./globals.css";

export const metadata: Metadata = {
  title: "IMS — System Status",
  description: "Inventory Management System live API and database readiness status.",
};

interface RootLayoutProps {
  children: ReactNode;
}

export default function RootLayout({ children }: RootLayoutProps) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-muted text-foreground antialiased">
        <div className="flex min-h-screen flex-col">
          <header className="border-b border-border bg-background">
            <div className="mx-auto flex w-full max-w-5xl items-center justify-between px-4 py-4 sm:px-6 lg:px-8">
              <div className="flex items-center gap-3">
                <span
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-primary text-xs font-semibold tracking-wider text-primary-foreground"
                  aria-hidden="true"
                >
                  IMS
                </span>
                <div>
                  <p className="text-sm font-semibold leading-tight text-foreground">
                    Inventory Management System
                  </p>
                  <p className="text-xs text-slate-500">Lean v1 · Walking Skeleton</p>
                </div>
              </div>
              <span className="rounded-full border border-border bg-muted px-2.5 py-1 font-mono text-xs text-slate-600">
                /api/v1/health/ready
              </span>
            </div>
          </header>

          <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 py-8 sm:px-6 lg:px-8">
            {children}
          </main>
        </div>
      </body>
    </html>
  );
}
