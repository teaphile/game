"use client";

import { useEffect, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Loading } from "@/components/ui";
import { useSession, type Profile } from "@/lib/use-session";
import type { User } from "@supabase/supabase-js";

// Gate for pages that need a signed-in, onboarded player. Row level security still
// protects every query; this only avoids showing empty screens.
export function RequireReady({ children }: { children: (ctx: { user: User; profile: Profile }) => ReactNode }) {
  const session = useSession();
  const router = useRouter();

  useEffect(() => {
    if (session.status === "signed_out") router.replace("/login");
    if (session.status === "needs_onboarding") router.replace("/onboarding");
  }, [session.status, router]);

  if (session.status !== "ready") return <Loading />;
  return <>{children({ user: session.user, profile: session.profile })}</>;
}
