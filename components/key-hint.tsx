export function KeyHint({ children }: { children?: React.ReactNode }) {
  if (children === null || children === undefined || children === '') {
    return null;
  }
  return (
    <kbd
      aria-hidden="true"
      className="rounded border border-current/15 px-1 font-mono text-[10px] leading-4 opacity-60"
    >
      {children}
    </kbd>
  );
}
