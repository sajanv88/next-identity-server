import { LOGO } from "@/components/brand-mark/logo";
import { PRODUCT_NAME } from "@/content/site";

// What the site's link previews share: the fonts, the colors and the brand. ImageResponse draws
// with Satori: no CSS variables and no stylesheets, so the colors are nuvui's dark theme written
// out.

export const OG_COLORS = {
  background: "#030712",
  surface: "#0b1220",
  muted: "#111827",
  border: "#1f2937",
  foreground: "#f9fafb",
  mutedForeground: "#9ca3af",
  primary: "#60a5fa",
  primaryForeground: "#030712",
  success: "#4ade80",
};

/** The page behind a preview: the dark background with a faint grid. */
export const OG_BACKGROUND = {
  backgroundColor: OG_COLORS.background,
  backgroundImage:
    "linear-gradient(to right, rgba(31, 41, 55, 0.55) 1px, transparent 1px), linear-gradient(to bottom, rgba(31, 41, 55, 0.55) 1px, transparent 1px)",
  backgroundSize: "64px 64px",
  color: OG_COLORS.foreground,
  fontFamily: "Text, sans-serif",
} as const;

/**
 * A Google font as TrueType, which Satori reads (it can't read woff2), for only the characters
 * drawn. Fetched at build, as next/font fetches the page's; without it the default font draws.
 */
async function googleFont(
  family: string,
  weight: number,
  text: string,
): Promise<ArrayBuffer | null> {
  try {
    const query = `family=${encodeURIComponent(family)}:wght@${weight}&text=${encodeURIComponent(text)}`;
    const css = await (await fetch(`https://fonts.googleapis.com/css2?${query}`)).text();
    const url = css.match(/src: url\((.+?)\) format\('(?:opentype|truetype)'\)/)?.[1];
    if (!url) return null;
    const font = await fetch(url);
    return font.ok ? await font.arrayBuffer() : null;
  } catch {
    return null;
  }
}

/**
 * The site's three faces, for the characters a preview draws: IBM Plex Sans Condensed as
 * "Display", IBM Plex Sans as "Text" and IBM Plex Mono as "Code".
 */
export async function ogFonts(words: string, code = "") {
  const text = `${PRODUCT_NAME}${words}`;
  const fonts = await Promise.all([
    googleFont("IBM Plex Sans Condensed", 600, text).then(
      (data) => data && { name: "Display", data, weight: 600 as const },
    ),
    googleFont("IBM Plex Sans", 400, text).then(
      (data) => data && { name: "Text", data, weight: 400 as const },
    ),
    code
      ? googleFont("IBM Plex Mono", 400, code).then(
          (data) => data && { name: "Code", data, weight: 400 as const },
        )
      : null,
  ]);
  return fonts.filter((font) => font !== null);
}

/** The logo and the product's name, as the top of every preview. */
export function OgBrand() {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 14,
        fontFamily: "Display, sans-serif",
        fontSize: 30,
        fontWeight: 600,
      }}
    >
      <svg width="44" height="44" viewBox={LOGO.viewBox} fill="none" aria-hidden="true">
        <path d={LOGO.tilePath} fill={LOGO.tile} />
        <path d={LOGO.markPath} fill={LOGO.mark} fillRule="evenodd" clipRule="evenodd" />
      </svg>
      {PRODUCT_NAME}
    </div>
  );
}
