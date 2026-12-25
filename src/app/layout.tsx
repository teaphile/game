import type { Metadata, Viewport } from "next";
import "@fontsource-variable/manrope";
import "@fontsource-variable/bricolage-grotesque";
import "./globals.css";
import { AppShell } from "@/components/navigation/app-shell";
import { ServiceWorkerRegister } from "@/components/navigation/sw-register";

export const metadata: Metadata = {
  title: { default: "LORE CLUB", template: "%s · LORE CLUB" },
  description: "A private party game for your friend group: write, guess, vote, reveal.",
  applicationName: "LORE CLUB",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "LORE CLUB", statusBarStyle: "black-translucent" },
  icons: { icon: "/icons/icon-192.png", apple: "/icons/icon-192.png" },
};

export const viewport: Viewport = {
  themeColor: "#0d0b1a",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="font-sans antialiased">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-lime focus:px-3 focus:py-2 focus:text-ink">
          Skip to content
        </a>
        <AppShell>{children}</AppShell>
        <ServiceWorkerRegister />
      </body>
    </html>
  );
}
