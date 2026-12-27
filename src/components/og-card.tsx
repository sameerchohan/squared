import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";

/**
 * The card a messaging app shows under a Squared link: one design for the
 * app itself and for an invite. 1200×630, drawn on the server from the same
 * colours and typeface as the app (IBM Plex Sans, OFL, in fonts/ as TTF
 * because the image renderer can't read woff2).
 */
export const OG_SIZE = { width: 1200, height: 630 };

const GREEN = "#143b30";
const PAPER = "#f4f1ea";
const MUTED = "#a9c3b8";

// The bare SquaredMark (no tile), as on the masthead, since the card is pine already.
const MARK = `data:image/svg+xml;base64,${Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="6 6 52 52"><path fill="#f4faf7" d="M11 6H29.2A5 5 0 0 1 34.2 11V24.8A5 5 0 0 0 39.2 29.8H53A5 5 0 0 1 58 34.8V53A5 5 0 0 1 53 58H11A5 5 0 0 1 6 53V11A5 5 0 0 1 11 6Z"/><path fill="#6bbfa2" d="M42.2 6H53A5 5 0 0 1 58 11V21.8A5 5 0 0 1 53 26.8H42.2A5 5 0 0 1 37.2 21.8V11A5 5 0 0 1 42.2 6Z"/></svg>`
).toString("base64")}`;

async function fonts() {
  const dir = join(process.cwd(), "src/app/fonts");
  const [regular, semibold] = await Promise.all([
    readFile(join(dir, "ibm-plex-sans-latin-400-normal.ttf")),
    readFile(join(dir, "ibm-plex-sans-latin-600-normal.ttf")),
  ]);
  return [
    { name: "Plex", data: regular, weight: 400 as const, style: "normal" as const },
    { name: "Plex", data: semibold, weight: 600 as const, style: "normal" as const },
  ];
}

function host() {
  try {
    return new URL(process.env.APP_URL ?? "").host || "squared.sameerchohan.com";
  } catch {
    return "squared.sameerchohan.com";
  }
}

export async function ogCard({
  eyebrow,
  title,
  subtitle,
  action,
}: {
  eyebrow?: string;
  title: string;
  subtitle: string;
  /** A button-like label, for a card that asks for something (joining). */
  action?: string;
}) {
  const long = Math.max(...title.split("\n").map((l) => l.length)) > 26;
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          padding: "64px 80px 56px",
          backgroundColor: GREEN,
          backgroundImage: `radial-gradient(circle at 92% 0%, rgba(79,174,142,0.32), rgba(20,59,48,0) 58%)`,
          color: PAPER,
          fontFamily: "Plex",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={MARK} width={50} height={50} alt="" />
          <div style={{ fontSize: 34, fontWeight: 600, letterSpacing: -0.5 }}>Squared</div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", marginTop: "auto", marginBottom: "auto" }}>
          {eyebrow && <div style={{ fontSize: 34, color: MUTED, marginBottom: 14 }}>{eyebrow}</div>}
          {/* A line break in the title is kept, so a headline breaks where it reads well. */}
          <div style={{ display: "flex", flexDirection: "column", fontSize: long ? 76 : 92, fontWeight: 600, lineHeight: 1.04, letterSpacing: -2.5, maxWidth: 1040 }}>
            {title.split("\n").map((line) => (
              <div key={line} style={{ display: "flex" }}>
                {line}
              </div>
            ))}
          </div>
          <div style={{ fontSize: 30, color: MUTED, marginTop: 22, maxWidth: 900, lineHeight: 1.35 }}>{subtitle}</div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderTop: "1px solid rgba(244,241,234,0.14)",
            paddingTop: 28,
          }}
        >
          {action ? (
            <div style={{ display: "flex", fontSize: 28, fontWeight: 600, background: PAPER, color: GREEN, padding: "12px 28px", borderRadius: 999 }}>
              {action}
            </div>
          ) : (
            <div style={{ fontSize: 26, color: MUTED }}>Venmo · Cash App · Zelle</div>
          )}
          <div style={{ fontSize: 26, color: MUTED }}>{host()}</div>
        </div>
      </div>
    ),
    { ...OG_SIZE, fonts: await fonts() }
  );
}
