import { formatAbsolute, formatRelative } from '../logic/time';

/** "3 days ago", with the absolute local date and time in a tooltip. */
export function RelTime({ iso, never = 'Never' }: { iso: string | null | undefined; never?: string }) {
  if (!iso) return <span className="muted">{never}</span>;
  return (
    <time dateTime={iso} title={formatAbsolute(iso)}>
      {formatRelative(iso)}
    </time>
  );
}
