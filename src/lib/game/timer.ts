// Countdown math. The deadline is a PostgreSQL timestamp; the browser clock may be
// wrong, so remaining time is measured against the server's `server_now`.

export function serverClockOffsetMs(serverNowIso: string, localNowMs: number): number {
  return Date.parse(serverNowIso) - localNowMs;
}

export function remainingSeconds(deadlineIso: string | null, offsetMs: number, localNowMs: number): number | null {
  if (!deadlineIso) return null;
  const serverNowMs = localNowMs + offsetMs;
  return Math.max(0, Math.ceil((Date.parse(deadlineIso) - serverNowMs) / 1000));
}

export function formatCountdown(seconds: number | null): string {
  if (seconds === null) return "—";
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}
