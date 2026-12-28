import {
  EscrowStatus,
  Prisma,
  RentalApplicationStatus as Status,
} from '../../generated/prisma/client';

/**
 * PENDING waits for the agent, ACTIVE is accepted, CANCELLED is declined or
 * withdrawn.
 *
 * Applicants used to mark their own application paid and signed, with no
 * payment taken and no agent involved. Those rows are DEPOSIT_PAID, or ACTIVE
 * with a signedAt. Nobody has answered them, so they count as waiting.
 */
export const UNANSWERED = {
  OR: [
    {
      status: {
        in: [Status.PENDING, Status.DEPOSIT_PAID, Status.AGREEMENT_SIGNED],
      },
    },
    { status: Status.ACTIVE, signedAt: { not: null } },
  ],
} satisfies Prisma.RentalApplicationWhereInput;

/** Shows an older self-signed application as what it is: still waiting. */
export function honest<
  T extends {
    status: Status;
    signedAt: Date | null;
    escrowStatus: EscrowStatus;
  },
>(application: T): T {
  const { status, signedAt } = application;
  const waiting =
    status === Status.DEPOSIT_PAID ||
    status === Status.AGREEMENT_SIGNED ||
    (status === Status.ACTIVE && signedAt !== null);
  return {
    ...application,
    status: waiting ? Status.PENDING : status,
    signedAt: null,
    escrowStatus: EscrowStatus.NONE,
  };
}
