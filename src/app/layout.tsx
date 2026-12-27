import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";

// IBM Plex Sans is drawn for financial and enterprise interfaces: unambiguous
// digits, a 6 and 8 that never read as each other, and a neutral voice that
// stays out of the way of the numbers.
//
// Served from files in the repo (SIL Open Font License, fonts/OFL.txt) rather
// than next/font/google, which downloads them from Google during every build.
// That download failed in CI twice in a day and took the build down with it;
// a build shouldn't depend on a third party being reachable for a typeface
// that never changes. Latin only, the four weights the interface uses.
const plexSans = localFont({
  src: [
    { path: "./fonts/ibm-plex-sans-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/ibm-plex-sans-latin-500-normal.woff2", weight: "500", style: "normal" },
    { path: "./fonts/ibm-plex-sans-latin-600-normal.woff2", weight: "600", style: "normal" },
    { path: "./fonts/ibm-plex-sans-latin-700-normal.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-plex-sans",
  display: "swap",
});

// The masthead is a deep pine in both themes, so Safari's chrome on iOS can
// be painted the same colour and the app reads as one surface to the top of
// the screen. No maximum-scale: pinch zoom stays available.
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#143b30" },
    { media: "(prefers-color-scheme: dark)", color: "#10241e" },
  ],
};

export const metadata: Metadata = {
  // Absolute URLs for preview images, which messaging apps fetch on their own.
  metadataBase: new URL(process.env.APP_URL ?? "http://localhost:3000"),
  title: "Squared — Split expenses, settle up for real",
  description:
    "Track shared expenses with friends and settle up with the payment apps you already use.",
  openGraph: {
    title: "Squared — Split expenses, settle up for real",
    description: "Track shared costs with friends, then pay each other back in the apps you already use.",
    siteName: "Squared",
    type: "website",
  },
  twitter: { card: "summary_large_image" },
};

// Runs before first paint, so a saved theme is applied while the HTML is
// still parsing. Reading it in an effect instead would render the default
// theme first and visibly flash to the chosen one on hydration.
const NO_FLASH_THEME = `
try {
  var t = localStorage.getItem("squared-theme");
  if (t === "light" || t === "dark") {
    document.documentElement.setAttribute("data-theme", t);
  }
} catch (e) {}
`;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${plexSans.variable} h-full`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: NO_FLASH_THEME }} />
      </head>
      <body className="min-h-full">{children}</body>
    </html>
  );
}
