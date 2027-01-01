import { LOGO } from "./logo";
import "./brand-mark.scss";

/** The logo beside the product's name, which says what it is: the picture itself is hidden. */
export function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <svg
      className="brand-mark"
      width={size}
      height={size}
      viewBox={LOGO.viewBox}
      fill="none"
      aria-hidden="true"
    >
      <path className="brand-mark__tile" d={LOGO.tilePath} />
      <path className="brand-mark__mark" d={LOGO.markPath} fillRule="evenodd" clipRule="evenodd" />
    </svg>
  );
}
