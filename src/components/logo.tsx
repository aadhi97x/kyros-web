/** The name with its mark: a centre circle and halfway line. */
export function Logo() {
  return (
    <span className="inline-flex items-center gap-2 text-lg font-extrabold tracking-tight">
      <svg viewBox="0 0 24 24" className="size-6" aria-hidden>
        <rect width="24" height="24" rx="6" fill="#15803d" />
        <circle cx="12" cy="12" r="5" fill="none" stroke="#fff" strokeWidth="1.8" />
        <path d="M12 2.5v19" stroke="#fff" strokeWidth="1.8" />
      </svg>
      Kyros
    </span>
  );
}
