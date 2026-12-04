import type { Metadata } from "next";
import type { ReactNode } from "react";
import "../globals.css";
import { themeBootScript } from "@/lib/boot-scripts";

export const metadata: Metadata = {
  title: "Red Theory",
  robots: { index: false, follow: false },
  icons: { icon: [{ url: "/favicon.ico" }, { url: "/brand/favicon-64.png", type: "image/png", sizes: "64x64" }], apple: "/brand/apple-touch-icon.png" },
};

export default function SystemLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" dir="ltr" className="h-full" suppressHydrationWarning>
      <body className="min-h-full antialiased">
        <script dangerouslySetInnerHTML={{ __html: themeBootScript }} />
        {children}
      </body>
    </html>
  );
}
