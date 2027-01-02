import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { PaystackService } from '../payments/paystack.service';
import {
  MEMBERSHIP_AMOUNT_KOBO,
  MEMBERSHIP_CHANNELS,
  MEMBERSHIP_WINDOW_MS,
  membershipSelect,
  needsMembership,
  oneMonthAfter,
} from './membership';

@Injectable()
export class MembershipService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly paystack: PaystackService,
    private readonly config: ConfigService,
  ) {}

  async get(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        role: true,
        staffProfile: membershipSelect.staffProfile,
        membership: true,
        membershipPayments: {
          orderBy: { createdAt: 'desc' },
          take: 50,
          select: {
            id: true,
            amountKobo: true,
            periodStart: true,
            periodEnd: true,
          },
        },
      },
    });
    const paidUntil = user.membership?.paidUntil ?? null;
    return {
      required: needsMembership(user),
      accessUntil: paidUntil,
      canPayAhead: this.canPayAhead(paidUntil),
      pendingReference: user.membership?.checkoutReference ?? null,
      amountKobo: MEMBERSHIP_AMOUNT_KOBO,
      payments: user.membershipPayments,
    };
  }

  private canPayAhead(paidUntil: Date | null): boolean {
    const left = (paidUntil?.getTime() ?? 0) - Date.now();
    return left > 0 && left <= MEMBERSHIP_WINDOW_MS;
  }

  async checkout(
    userId: string,
    mobile: boolean,
  ): Promise<{ paymentUrl: string | null; reference: string }> {
    return this.prisma.$transaction(
      async (tx) => {
        // One checkout at a time per person, across their devices.
        await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
        const user = await tx.user.findUniqueOrThrow({
          where: { id: userId },
          select: {
            role: true,
            email: true,
            emailVerifiedAt: true,
            staffProfile: membershipSelect.staffProfile,
            membership: true,
          },
        });
        if (!needsMembership(user))
          throw new BadRequestException('This account doesn’t need a plan.');
        if (!user.emailVerifiedAt)
          throw new ForbiddenException('Verify your email before you pay.');
        const paidUntil = user.membership?.paidUntil ?? null;
        if (
          (paidUntil?.getTime() ?? 0) > Date.now() &&
          !this.canPayAhead(paidUntil)
        )
          throw new BadRequestException('Your current month has not ended.');

        const { checkoutReference, checkoutUrl } = user.membership ?? {};
        if (checkoutReference && checkoutUrl) {
          const pending =
            await this.paystack.verifyTransactionRaw(checkoutReference);
          if (pending.status === 'success')
            return { reference: checkoutReference, paymentUrl: null };
          if (
            pending.status !== 'failed' &&
            pending.amount === MEMBERSHIP_AMOUNT_KOBO
          )
            return { reference: checkoutReference, paymentUrl: checkoutUrl };
        }

        const reference = `PLMEM-${randomUUID()}`;
        const site =
          this.config.get<string>('FRONTEND_URL') || 'https://propertyloop.ng';
        const { authorization_url: paymentUrl } =
          await this.paystack.initializeSubscriptionTransaction({
            email: user.email,
            amount: MEMBERSHIP_AMOUNT_KOBO,
            channels: MEMBERSHIP_CHANNELS,
            reference,
            callback_url: mobile
              ? this.paystack.buildMobileReturnUrl(
                  'propertyloopmobile://membership',
                )
              : new URL(
                  `/membership/callback?ref=${reference}`,
                  site,
                ).toString(),
            metadata: { type: 'membership', userId },
          });
        const checkout = {
          checkoutReference: reference,
          checkoutUrl: paymentUrl,
        };
        await tx.membership.upsert({
          where: { userId },
          create: { userId, ...checkout },
          update: checkout,
        });
        return { reference, paymentUrl };
      },
      { timeout: 45000 },
    );
  }

  /** Confirms a payment when someone comes back, without waiting for Paystack. */
  async verify(userId: string, reference: string) {
    const data = await this.paystack.verifyTransactionRaw(reference);
    if (
      data.metadata?.type !== 'membership' ||
      data.metadata?.userId !== userId
    )
      throw new BadRequestException('That payment isn’t for this account.');
    await this.recordPayment(data);
    const membership = await this.prisma.membership.findUnique({
      where: { userId },
      select: { paidUntil: true },
    });
    return {
      paymentStatus: data.status,
      accessUntil: membership?.paidUntil ?? null,
    };
  }

  /**
   * Adds a month for a payment Paystack confirms. Safe to call again for the
   * same payment. It doesn't ask for the payment to match the saved checkout:
   * a transfer can land after its link was replaced, and it is still paid for.
   */
  async recordPayment(data: any): Promise<void> {
    const userId = data.metadata?.userId;
    const paidAt = new Date(data.paid_at ?? data.paidAt ?? '');
    if (
      data.metadata?.type !== 'membership' ||
      data.status !== 'success' ||
      data.amount !== MEMBERSHIP_AMOUNT_KOBO ||
      data.currency !== 'NGN' ||
      typeof data.reference !== 'string' ||
      typeof userId !== 'string' ||
      !Number.isFinite(paidAt.getTime())
    )
      return;

    await this.prisma.$transaction(async (tx) => {
      const [user] = await tx.$queryRaw<
        { id: string }[]
      >`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      if (!user) return;
      const membership = await tx.membership.findUnique({ where: { userId } });
      // A month paid for early starts when the current one ends.
      const periodStart = new Date(
        Math.max(paidAt.getTime(), membership?.paidUntil?.getTime() ?? 0),
      );
      const periodEnd = oneMonthAfter(periodStart);
      const { count } = await tx.membershipPayment.createMany({
        data: {
          userId,
          amountKobo: MEMBERSHIP_AMOUNT_KOBO,
          paystackRef: data.reference,
          periodStart,
          periodEnd,
        },
        skipDuplicates: true,
      });
      if (!count) return;
      const paid = {
        paidUntil: periodEnd,
        ...(membership?.checkoutReference === data.reference && {
          checkoutReference: null,
          checkoutUrl: null,
        }),
      };
      await tx.membership.upsert({
        where: { userId },
        create: { userId, ...paid },
        update: paid,
      });
    });
  }
}
