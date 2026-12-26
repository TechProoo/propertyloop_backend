import { ConfigService } from '@nestjs/config';
import {
  SubscriptionStatus,
  SubscriptionTier,
} from '../../generated/prisma/client';
import { AGENT_MONTHLY_AMOUNT_KOBO } from '../agents/agent-subscription';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { PaymentsService } from './payments.service';
import { PaystackService } from './paystack.service';

describe('agent subscription payments', () => {
  const reference = 'PLSUB-example';
  const paidAt = '2027-01-31T12:00:00.000Z';
  const payment = {
    reference,
    status: 'success',
    amount: AGENT_MONTHLY_AMOUNT_KOBO,
    currency: 'NGN',
    paid_at: paidAt,
    metadata: {
      type: 'agent_subscription',
      tier: SubscriptionTier.MONTHLY,
      agentProfileId: 'agent-profile',
      userId: 'agent-user',
    },
  };
  const tx = {
    $queryRaw: jest.fn(),
    agentSubscriptionCheckout: { findUnique: jest.fn(), delete: jest.fn() },
    subscriptionPayment: { createMany: jest.fn() },
    agentProfile: { updateMany: jest.fn() },
  };
  const prisma = {
    $transaction: (transaction: (client: typeof tx) => Promise<void>) =>
      transaction(tx),
  };
  const service = new PaymentsService(
    prisma as unknown as PrismaService,
    {} as PaystackService,
    new ConfigService(),
    {} as NotificationsService,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    tx.agentSubscriptionCheckout.findUnique.mockResolvedValue({
      agentProfileId: 'agent-profile',
      reference,
      agentProfile: { userId: 'agent-user' },
    });
    tx.subscriptionPayment.createMany.mockResolvedValue({ count: 1 });
  });

  it('grants one calendar month after the verified charge and consumes the checkout', async () => {
    await service.handleSubscriptionChargeSuccess(payment);

    expect(tx.subscriptionPayment.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          amountKobo: AGENT_MONTHLY_AMOUNT_KOBO,
          billingPeriodStart: new Date(paidAt),
          billingPeriodEnd: new Date('2027-02-28T12:00:00.000Z'),
          paystackRef: reference,
        }),
      }),
    );
    expect(tx.agentProfile.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          subscriptionStatus: SubscriptionStatus.ACTIVE,
        }),
      }),
    );
    expect(tx.agentSubscriptionCheckout.delete).toHaveBeenCalledWith({
      where: { reference },
    });
  });

  it.each([{ amount: 5_000_000 }, { status: 'pending' }, { currency: 'USD' }])(
    'rejects a charge that does not meet the plan requirements (%j)',
    async (overrides) => {
      await service.handleSubscriptionChargeSuccess({
        ...payment,
        ...overrides,
      });
      expect(tx.subscriptionPayment.createMany).not.toHaveBeenCalled();
    },
  );

  it('does not activate a charge without the registered checkout', async () => {
    tx.agentSubscriptionCheckout.findUnique.mockResolvedValue(null);
    await service.handleSubscriptionChargeSuccess(payment);
    expect(tx.subscriptionPayment.createMany).not.toHaveBeenCalled();
  });

  it('does not extend access when Paystack resends a paid invoice', async () => {
    tx.$queryRaw.mockResolvedValue([
      { id: 'agent-profile', subscriptionStatus: SubscriptionStatus.ACTIVE },
    ]);
    tx.subscriptionPayment.createMany.mockResolvedValue({ count: 0 });
    await service.handleSubscriptionRenewal({
      paid: true,
      paid_at: paidAt,
      subscription: { subscription_code: 'SUB_example' },
      transaction: payment,
    });
    expect(tx.subscriptionPayment.createMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true }),
    );
    expect(tx.agentProfile.updateMany).not.toHaveBeenCalled();
  });
});
