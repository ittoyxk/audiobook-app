import type { SVGProps } from "react";

interface IconProps extends SVGProps<SVGSVGElement> {
  size?: number;
}

function base(size: number): SVGProps<SVGSVGElement> {
  return {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
}

export function IconHeadphones({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <path d="M4 14v-2a8 8 0 0 1 16 0v2" />
      <path d="M4 14h2.2a1 1 0 0 1 1 1v3.5a1 1 0 0 1-1 1H5.5A1.5 1.5 0 0 1 4 18v-4Z" />
      <path d="M20 14h-2.2a1 1 0 0 0-1 1v3.5a1 1 0 0 0 1 1h.7a1.5 1.5 0 0 0 1.5-1.5V14Z" />
    </svg>
  );
}

export function IconBook({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H19v15H6.5A2.5 2.5 0 0 0 4 20.5v-15Z" />
      <path d="M4 20.5A2.5 2.5 0 0 1 6.5 18H19v3H6.5A2.5 2.5 0 0 1 4 20.5Z" />
      <path d="M8.5 7.5h6" />
    </svg>
  );
}

export function IconPlay({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} fill="currentColor" stroke="none" {...rest}>
      <path d="M8 5.2c0-.9 1-1.5 1.8-1L19 10.9c.8.5.8 1.7 0 2.2L9.8 19.8c-.8.5-1.8-.1-1.8-1V5.2Z" />
    </svg>
  );
}

export function IconPause({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} fill="currentColor" stroke="none" {...rest}>
      <rect x="6.5" y="5" width="4" height="14" rx="1.3" />
      <rect x="13.5" y="5" width="4" height="14" rx="1.3" />
    </svg>
  );
}

export function IconPrev({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} fill="currentColor" stroke="none" {...rest}>
      <path d="M7 6a1 1 0 0 1 2 0v12a1 1 0 0 1-2 0V6Z" />
      <path d="M18.6 5.6c.7-.4 1.4.1 1.4.9v11c0 .8-.7 1.3-1.4.9L9.4 12.9a1 1 0 0 1 0-1.8l9.2-5.5Z" />
    </svg>
  );
}

export function IconNext({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} fill="currentColor" stroke="none" {...rest}>
      <path d="M15 6a1 1 0 0 1 2 0v12a1 1 0 0 1-2 0V6Z" />
      <path d="M5.4 5.6C4.7 5.2 4 5.7 4 6.5v11c0 .8.7 1.3 1.4.9l9.2-5.5a1 1 0 0 0 0-1.8L5.4 5.6Z" />
    </svg>
  );
}

export function IconRewind({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <path d="M4 8a8.5 8.5 0 1 1 .8 7.6" />
      <path d="M4 4v4h4" />
      <path d="M12 8.5v4l2.8 1.6" />
    </svg>
  );
}

export function IconForward({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <path d="M20 8a8.5 8.5 0 1 0-.8 7.6" />
      <path d="M20 4v4h-4" />
      <path d="M12 8.5v4l2.8 1.6" />
    </svg>
  );
}

export function IconSearch({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" />
    </svg>
  );
}

export function IconPlus({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function IconSettings({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2.2" />
      <circle cx="9" cy="17" r="2.2" />
    </svg>
  );
}

export function IconRefresh({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <path d="M20 11a8 8 0 0 0-14.3-4.3L4 8.5" />
      <path d="M4 4v4.5h4.5" />
      <path d="M4 13a8 8 0 0 0 14.3 4.3L20 15.5" />
      <path d="M20 20v-4.5h-4.5" />
    </svg>
  );
}

export function IconFolder({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <path d="M3.5 6.5A2 2 0 0 1 5.5 4.5h4l2 2.5h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-12a2 2 0 0 1-2-2v-10.5Z" />
    </svg>
  );
}

export function IconChevronLeft({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <path d="m14.5 5.5-6.5 6.5 6.5 6.5" />
    </svg>
  );
}

export function IconClose({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

export function IconTrash({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <path d="M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12" />
    </svg>
  );
}

export function IconCheck({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </svg>
  );
}

export function IconLoader({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest} className={`spin ${rest.className ?? ""}`}>
      <path d="M12 3.5a8.5 8.5 0 1 0 8.5 8.5" />
    </svg>
  );
}

export function IconList({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <path d="M8 6.5h12M8 12h12M8 17.5h12" />
      <circle cx="4" cy="6.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="4" cy="12" r="1" fill="currentColor" stroke="none" />
      <circle cx="4" cy="17.5" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconSkipHeadTail({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <path d="M5 5v14" />
      <path d="M10 8.5 14.5 12 10 15.5v-7Z" fill="currentColor" stroke="none" />
      <path d="M19 5v14" />
      <path d="M5 5h14" strokeDasharray="1 2.6" />
    </svg>
  );
}

export function IconUser({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M5 19.5c1.2-3.2 3.8-5 7-5s5.8 1.8 7 5" />
    </svg>
  );
}

export function IconWifiOff({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <path d="M4 4l16 16" />
      <path d="M8.5 15.5a5 5 0 0 1 7 0" />
      <path d="M5.5 12a9 9 0 0 1 3.2-2.2M12 9.5c2.4 0 4.7.9 6.5 2.5" />
      <circle cx="12" cy="18.8" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconChevronRight({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <path d="m9.5 5.5 6.5 6.5-6.5 6.5" />
    </svg>
  );
}

export function IconEdit({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <path d="M4.5 19.5h4l10-10a2.1 2.1 0 0 0-3-3l-10 10v3Z" />
      <path d="m13.5 8.5 2.8 2.8" />
    </svg>
  );
}

export function IconLock({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <rect x="5" y="10.5" width="14" height="9.5" rx="2.2" />
      <path d="M8.2 10.5V8a3.8 3.8 0 0 1 7.6 0v2.5" />
      <circle cx="12" cy="15.2" r="1.1" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconTimer({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <circle cx="12" cy="13" r="7.5" />
      <path d="M12 9.5V13l2.4 1.5" />
      <path d="M9.5 3.5h5" />
      <path d="m18.2 5.4 1.4 1.4" />
    </svg>
  );
}

export function IconHistory({ size = 20, ...rest }: IconProps) {
  return (
    <svg {...base(size)} {...rest}>
      <path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 8.6" />
      <path d="M4.5 4.6v4h4" />
      <path d="M12 8.6V12l2.5 1.6" />
    </svg>
  );
}
