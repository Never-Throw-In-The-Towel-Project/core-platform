import type { CoachingIcon } from "./data";

/** Line icons for the coaching "what you get" list (decorative; square caps to match the Check mark). */
export function CoachingIconSvg({ icon }: { icon: CoachingIcon }) {
  const paths: Record<CoachingIcon, React.ReactNode> = {
    // Calendar
    calendar: (
      <>
        <rect x="3.5" y="5" width="17" height="15.5" />
        <path d="M3.5 10h17M8 3v4M16 3v4M8 14h2M14 14h2M8 17h2" />
      </>
    ),
    // Speech bubble (a generic chat mark, not the WhatsApp logo)
    chat: <path d="M4 4.5h16v11.5h-9l-5 4v-4H4z" />,
    // Target
    target: (
      <>
        <circle cx="12" cy="12" r="8.5" />
        <circle cx="12" cy="12" r="4.5" />
        <circle cx="12" cy="12" r="0.75" fill="currentColor" />
      </>
    ),
    // Laptop
    laptop: (
      <>
        <rect x="5" y="5" width="14" height="10" />
        <path d="M2.5 19h19" />
      </>
    ),
  };
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="square">
      {paths[icon]}
    </svg>
  );
}
