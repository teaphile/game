import type { ButtonHTMLAttributes, ReactNode } from "react";

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-2xl border border-line bg-panel p-4 ${className}`}>{children}</section>;
}

export function Button({
  variant = "primary",
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "danger" }) {
  const styles = {
    primary: "bg-lime text-ink font-bold hover:brightness-110",
    ghost: "border border-line text-white hover:bg-panel",
    danger: "bg-ember/90 text-ink font-bold hover:brightness-110",
  }[variant];
  return (
    <button
      {...props}
      className={`min-h-12 rounded-xl px-4 text-base transition disabled:cursor-not-allowed disabled:opacity-50 ${styles} ${className}`}
    />
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm font-semibold text-white/85">
      {label}
      {children}
      {hint && <span className="text-xs font-normal text-white/50">{hint}</span>}
    </label>
  );
}

export const inputClass =
  "min-h-12 w-full rounded-xl border border-line bg-ink px-3 text-base text-white placeholder:text-white/35 focus:border-violet focus:outline-none focus:ring-2 focus:ring-violet/50";

export function Notice({ tone = "info", children }: { tone?: "info" | "error" | "success"; children: ReactNode }) {
  const styles = {
    info: "border-sky/40 bg-sky/10 text-sky",
    error: "border-ember/50 bg-ember/10 text-ember",
    success: "border-lime/40 bg-lime/10 text-lime",
  }[tone];
  return <p role={tone === "error" ? "alert" : "status"} className={`rounded-xl border px-3 py-2 text-sm ${styles}`}>{children}</p>;
}

export function Loading({ label = "Loading…" }: { label?: string }) {
  return <p className="py-10 text-center text-white/60" role="status">{label}</p>;
}

export function Avatar({ name, avatarKey }: { name: string; avatarKey: string }) {
  const colours: Record<string, string> = {
    violet: "bg-violet", lime: "bg-lime text-ink", ember: "bg-ember text-ink", sky: "bg-sky text-ink",
    rose: "bg-rose-400 text-ink", teal: "bg-teal-400 text-ink", sand: "bg-amber-200 text-ink", slate: "bg-slate-500",
  };
  return (
    <span aria-hidden="true" className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-bold ${colours[avatarKey] ?? "bg-violet"}`}>
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}
