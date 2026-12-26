import type { CSSProperties } from "react";
import { coverPalette, initialOf } from "../format";

interface BookCoverProps {
  seed: string;
  title: string;
  size?: "xs" | "sm" | "md" | "lg" | "xl" | "player";
  className?: string;
}

/** 程序化生成的书封：按书名稳定取色，不依赖任何外部图片资源。 */
export function BookCover({ seed, title, size = "md", className = "" }: BookCoverProps) {
  const palette = coverPalette(seed);
  const style = {
    "--cover-from": palette.from,
    "--cover-to": palette.to,
    "--cover-ink": palette.ink,
  } as CSSProperties;

  return (
    <div className={`cover cover--${size} ${className}`.trim()} style={style} aria-hidden="true">
      <span className="cover__label">有声书</span>
      <span className="cover__initial">{initialOf(title)}</span>
      <svg className="cover__wave" viewBox="0 0 120 40" preserveAspectRatio="none">
        <path d="M0 26 C 14 8, 26 8, 40 22 S 66 36, 80 20 S 106 6, 120 18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" opacity="0.55" />
        <path d="M0 34 C 16 18, 30 18, 44 30 S 70 42, 86 28 S 108 18, 120 28" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity="0.32" />
      </svg>
    </div>
  );
}
