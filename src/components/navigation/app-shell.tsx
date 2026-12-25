"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { getBrowserClient } from "@/lib/supabase/browser";
import { useSession } from "@/lib/use-session";

const NAV = [
  { href: "/clubs", label: "Clubs" },
  { href: "/settings", label: "Settings" },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const session = useSession();
  const signedIn = session.status === "ready";
  const hideChrome = pathname === "/login" || pathname.startsWith("/auth") || pathname === "/onboarding";

  async function signOut() {
    await getBrowserClient().auth.signOut();
    router.push("/login");
    router.refresh();
  }

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-xl flex-col">
      {!hideChrome && (
        <header className="flex items-center justify-between px-4 pt-[max(env(safe-area-inset-top),1rem)] pb-3">
          <Link href="/" className="font-display text-xl font-extrabold tracking-tight">
            LORE<span className="text-lime"> CLUB</span>
          </Link>
          {signedIn ? (
            <button onClick={signOut} className="rounded-full border border-line px-3 py-1.5 text-sm text-white/80 hover:bg-panel">
              Sign out
            </button>
          ) : (
            <Link href="/login" className="rounded-full bg-lime px-3 py-1.5 text-sm font-semibold text-ink">
              Log in
            </Link>
          )}
        </header>
      )}
      <main id="main" className="flex flex-1 flex-col px-4 pb-[calc(env(safe-area-inset-bottom)+6rem)]">
        {children}
      </main>
      {!hideChrome && signedIn && (
        <nav aria-label="Primary" className="fixed inset-x-0 bottom-0 z-40 mx-auto flex max-w-xl border-t border-line bg-ink/95 px-2 pt-2 pb-[max(env(safe-area-inset-bottom),0.75rem)] backdrop-blur">
          {NAV.map((item) => {
            const active = pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`flex-1 rounded-xl py-3 text-center text-sm font-semibold ${active ? "bg-violet/25 text-white" : "text-white/60"}`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
      )}
    </div>
  );
}
