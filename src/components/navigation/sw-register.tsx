"use client";

import { useEffect } from "react";

// Registers a minimal service worker that caches the app shell and the offline page.
// Game data is never cached: stale answers would be harmful during live rounds.
export function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }, []);
  return null;
}
