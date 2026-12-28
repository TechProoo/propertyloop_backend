const DAY = 24 * 60 * 60 * 1000;
const LAGOS_AHEAD = 60 * 60 * 1000;

/**
 * The calendar day a check-in or check-out falls on, as midnight UTC.
 *
 * The website sends "2026-12-29". Installed copies of the app send midnight on
 * the guest's phone, which in Lagos is 23:00 UTC the evening before, so the
 * day is always read on Lagos time.
 */
export function stayDay(value: Date): Date {
  return new Date(Math.floor((value.getTime() + LAGOS_AHEAD) / DAY) * DAY);
}

export function nightsBetween(checkIn: Date, checkOut: Date): number {
  return Math.round((checkOut.getTime() - checkIn.getTime()) / DAY);
}

/** "29 Dec to 31 Dec 2026" */
export function stayLabel(from: Date, to: Date): string {
  const checkIn = stayDay(from);
  const checkOut = stayDay(to);
  const label = (d: Date, year: boolean) =>
    d.toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      ...(year && { year: 'numeric' as const }),
      timeZone: 'UTC',
    });
  const sameYear = checkIn.getUTCFullYear() === checkOut.getUTCFullYear();
  return `${label(checkIn, !sameYear)} to ${label(checkOut, true)}`;
}
