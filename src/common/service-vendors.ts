import { Prisma, Role } from '../../generated/prisma/client';

/**
 * Artisan Corner: service providers (plumbers, cleaners, builders) that buyers
 * and agents could browse and book. Off at the company's request, matching the
 * flag of the same name in the app and on the website. Closing it here too
 * covers phones still running an older version of the app.
 */
export const ARTISAN_CORNER: boolean = false;

/**
 * People others may see. Marketplace sellers are VENDOR accounts as well, so
 * only vendors without a live store are hidden. You always see yourself.
 */
export function visibleUsers(viewerId?: string): Prisma.UserWhereInput {
  if (ARTISAN_CORNER) return {};
  const shown: Prisma.UserWhereInput[] = [
    { role: { not: Role.VENDOR } },
    { ownedStores: { some: { active: true } } },
  ];
  if (viewerId) shown.push({ id: viewerId });
  return { OR: shown };
}
