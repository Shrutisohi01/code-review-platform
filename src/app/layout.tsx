import type { Metadata } from "next";
import "./globals.css";

// Every page is rendered per request so the Content-Security-Policy nonce from src/proxy.ts can be applied.
export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Code Review", description: "AI code review powered by JEV" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
