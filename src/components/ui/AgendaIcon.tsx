import type { SVGProps } from "react";

export type AgendaDestination = "today" | "upcoming" | "calendar" | "tasks";

const shapes = {
  today: <>
    <path d="M6.5 15a5.5 5.5 0 0 1 11 0" className="nav-wash" />
    <path d="M3 15.5h18M7 19h10M12 3v2.5M4.5 6.5l1.8 1.8m13.2-1.8-1.8 1.8" />
  </>,
  upcoming: <>
    <path d="M5 5.5h11M7 2.8h7" />
    <rect x="3.5" y="8.5" width="17" height="12.5" rx="2.5" className="nav-wash" />
    <path d="M8 15h8m-3-3 3 3-3 3" />
  </>,
  calendar: <>
    <rect x="3.5" y="5.5" width="17" height="15" rx="2.5" className="nav-wash" />
    <path d="M7.5 3.5v4m9-4v4M4 10h16" />
    <rect x="7" y="13" width="4" height="4" rx=".8" fill="currentColor" stroke="none" />
  </>,
  tasks: <>
    <path d="M10 6h10M10 12h8M10 18h10" />
    <path d="m3 6 1.4 1.4L7 4.3" />
    <circle cx="5" cy="12" r="1.5" className="nav-wash" />
    <circle cx="5" cy="18" r="1.5" className="nav-wash" />
  </>,
};

export function AgendaIcon({ destination, ...props }: SVGProps<SVGSVGElement> & { destination: AgendaDestination }) {
  return <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>{shapes[destination]}</svg>;
}
