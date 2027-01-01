import { LOGO } from "./logo";

/** The logo beside the product's name, which says what it is: the picture itself is hidden. */
export function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox={LOGO.viewBox} fill="none" aria-hidden="true">
      <path d={LOGO.tilePath} fill={LOGO.tile} />
      <path d={LOGO.markPath} fill={LOGO.mark} fillRule="evenodd" clipRule="evenodd" />
    </svg>
  );
}
