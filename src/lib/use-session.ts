"use client";

import { useEffect, useState } from "react";
import type { User } from "@supabase/supabase-js";
import { getBrowserClient } from "@/lib/supabase/browser";

export interface Profile {
  id: string;
  username: string | null;
  display_name: string | null;
  avatar_key: string;
  onboarded_at: string | null;
}

export type SessionState =
  | { status: "loading" }
  | { status: "signed_out" }
  | { status: "needs_onboarding"; user: User }
  | { status: "ready"; user: User; profile: Profile };

// Resolves the signed-in user and profile. Pages use it to redirect appropriately.
export function useSession(): SessionState {
  const [state, setState] = useState<SessionState>({ status: "loading" });

  useEffect(() => {
    const supabase = getBrowserClient();
    let cancelled = false;

    async function resolve() {
      const { data } = await supabase.auth.getUser();
      if (cancelled) return;
      if (!data.user) return setState({ status: "signed_out" });
      const { data: profile } = await supabase
        .from("profiles")
        .select("id, username, display_name, avatar_key, onboarded_at")
        .eq("id", data.user.id)
        .maybeSingle();
      if (cancelled) return;
      if (!profile || !profile.onboarded_at) return setState({ status: "needs_onboarding", user: data.user });
      setState({ status: "ready", user: data.user, profile: profile as Profile });
    }

    resolve();
    const { data: sub } = supabase.auth.onAuthStateChange(() => resolve());
    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, []);

  return state;
}
