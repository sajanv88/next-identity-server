import { ImageResponse } from "next/og";
import { OG_BACKGROUND, OG_COLORS, OgBrand, ogFonts } from "@/components/og/og";
import { formatDay, getPosts, POST_SLUGS } from "@/content/blog/posts";
import { TAGS } from "@/content/blog/tags";
import { OG_IMAGE } from "@/content/site";

// A post's link preview, drawn once at build: the brand, the post's tag, its title, and when
// it was written.

export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return POST_SLUGS.map((slug) => ({ slug }));
}

export async function GET(_request: Request, { params }: RouteContext<"/blog/[slug]/og.png">) {
  const { slug } = await params;
  const post = (await getPosts()).find((item) => item.slug === slug);
  if (!post) return new Response(null, { status: 404 });

  const [tag] = post.tags;
  const kicker = tag ? TAGS[tag] : "Blog";
  const when = `${formatDay(post.date)} · ${post.minutes} min read`;
  const fonts = await ogFonts(`${kicker}${post.title}${when}Blog`, `Blog · ${kicker}`);

  return new ImageResponse(
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        width: "100%",
        height: "100%",
        padding: "56px 72px",
        ...OG_BACKGROUND,
      }}
    >
      <OgBrand />
      <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
        <div
          style={{
            display: "flex",
            color: OG_COLORS.primary,
            fontFamily: "Code, monospace",
            fontSize: 24,
          }}
        >
          Blog · {kicker}
        </div>
        <div
          style={{
            display: "flex",
            maxWidth: 1000,
            fontFamily: "Display, sans-serif",
            fontSize: post.title.length > 48 ? 64 : 76,
            fontWeight: 600,
            lineHeight: 1.05,
            letterSpacing: "-0.03em",
          }}
        >
          {post.title}
        </div>
      </div>
      <div style={{ display: "flex", color: OG_COLORS.mutedForeground, fontSize: 24 }}>{when}</div>
    </div>,
    { width: OG_IMAGE.width, height: OG_IMAGE.height, fonts },
  );
}
