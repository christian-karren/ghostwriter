import type { ButtonHTMLAttributes } from "react";

const paths = {
  pen: "m16 3 5 5M4 16 16.5 3.5a3.54 3.54 0 0 1 5 5L9 21H3l1-5Z",
  wave: "M4 9v6M8 5v14M12 3v18M16 7v10M20 10v4",
  settings: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm-2-5h4l.6 2.3 1.7 1 2.3-.6 2 3.4-1.7 1.7v2.4l1.7 1.7-2 3.4-2.3-.6-1.7 1L14 22h-4l-.6-2.3-1.7-1-2.3.6-2-3.4 1.7-1.7v-2.4L3.4 9.1l2-3.4 2.3.6 1.7-1L10 3Z",
  plus: "M12 5v14M5 12h14",
  search: "m21 21-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  email: "M3 5h18v14H3ZM3 6l9 7 9-7",
  blog: "M6 3h8l4 4v14H6ZM14 3v5h4M9 12h6M9 16h6",
  tweet: "M9 3 7 21M17 3l-2 18M4 9h17M3 15h17",
  // A single, continuous paperclip with both loops inside the viewBox.
  clip: "m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48",
  user: "M5 21v-2a7 7 0 0 1 14 0v2M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
  up: "M12 19V5m-6 6 6-6 6 6",
  check: "m5 12 4 4L19 6",
  close: "m6 6 12 12M6 18 18 6",
  panel: "M3 4h18v16H3ZM9 4v16m7-11-3 3 3 3",
  chat: "M21 11a8 8 0 0 1-8 8H7l-5 3 2-6v-5a8.5 8.5 0 0 1 17 0Z",
  copy: "M8 8h12v13H8ZM16 8V3H3v13h5",
  export: "M12 15V3m-5 5 5-5 5 5M4 14v7h16v-7",
  trash: "M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
  arrow: "M5 12h14m-6-6 6 6-6 6",
  folder: "M3 5h6l2 3h10v12H3Z",
  style: "M4 18 10 4h4l6 14M6 14h12M3 21h18",
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.65}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

export function IconButton({ label, icon, className = "", children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; icon?: IconName }) {
  return <button type="button" className={`studio-icon ${className}`} aria-label={label} title={label} {...props}>
    {children ?? (icon && <Icon name={icon} />)}
  </button>;
}
