import { HttpException, HttpStatus, SetMetadata } from '@nestjs/common';
import { Role } from '../../generated/prisma/client';

/** What buyers and marketplace sellers pay a month. Agents: agent-subscription.ts. */
export const MEMBERSHIP_AMOUNT_KOBO = 500_000;
export const MEMBERSHIP_CHANNELS = ['bank_transfer'];
/** How long before the end of a paid month someone is reminded and can pay. */
export const MEMBERSHIP_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

export const membershipSelect = {
  membership: { select: { paidUntil: true } },
  staffProfile: { select: { active: true } },
} as const;

/** Buyers and sellers pay. Staff don't, and most of them have buyer accounts. */
export function needsMembership(user: {
  role: Role;
  staffProfile?: { active: boolean } | null;
}): boolean {
  return (
    (user.role === Role.BUYER || user.role === Role.VENDOR) &&
    !user.staffProfile?.active
  );
}

export const ALLOW_UNPAID_MEMBER = 'allowUnpaidMember';
/**
 * Keeps a route open to buyers and sellers who haven't paid: what they already
 * bought or sold, and things that were never part of the plan.
 */
export const AllowUnpaidMember = () => SetMetadata(ALLOW_UNPAID_MEMBER, true);

interface MemberSession {
  needsMembership?: boolean;
  membershipUntil?: Date | null;
}

/**
 * Whether this request must be turned away until the person pays.
 *
 * The website always asks. Apps say X-Membership once they have a screen for it:
 * Android takes the payment there, and the iPhone app sends people to their
 * email without naming it (App Store rule 3.1.1). Older apps stay as they were.
 */
export function isUnpaidMember(
  session: MemberSession,
  request?: { headers?: Record<string, unknown> },
): boolean {
  if (!session.needsMembership) return false;
  if ((session.membershipUntil?.getTime() ?? 0) > Date.now()) return false;
  const headers = request?.headers ?? {};
  const isApp =
    String(headers['x-client-platform'] ?? '').toLowerCase() === 'mobile';
  return !isApp || headers['x-membership'] === '1';
}

export function membershipRequired() {
  return new HttpException(
    {
      code: 'MEMBERSHIP_REQUIRED',
      message: 'Pay for your monthly plan to use your account.',
    },
    HttpStatus.PAYMENT_REQUIRED,
  );
}

/** The same day next month, or that month's last day when it is shorter. */
export function oneMonthAfter(start: Date): Date {
  const end = new Date(start);
  end.setUTCDate(1);
  end.setUTCMonth(end.getUTCMonth() + 1);
  const lastDay = new Date(
    Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0),
  ).getUTCDate();
  end.setUTCDate(Math.min(start.getUTCDate(), lastDay));
  return end;
}
