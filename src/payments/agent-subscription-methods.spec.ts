import { ConfigService } from '@nestjs/config';
import { AGENT_MONTHLY_AMOUNT_KOBO } from '../agents/agent-subscription';
import { AgentsService } from '../agents/agents.service';
import { PaymentsService } from './payments.service';

const config = {
  get: (key: string) =>
    key === 'PAYSTACK_PLAN_AGENT_MONTHLY' ? 'PLN_agent' : undefined,
} as ConfigService;

describe('paying for the agent plan', () => {
  const tx = {
    $queryRaw: jest.fn(),
    agentSubscriptionCheckout: { findUnique: jest.fn(), delete: jest.fn() },
    subscriptionPayment: { createMany: jest.fn() },
    agentProfile: { updateMany: jest.fn() },
  };
  const prisma = {
    $transaction: (run: (client: typeof tx) => unknown) => run(tx),
    agentProfile: { updateMany: jest.fn() },
  };
  const paystack = { createSubscription: jest.fn() };
  const service = new PaymentsService(
    prisma as any,
    paystack as any,
    config,
    {} as any,
  );
  const payment = (channel: string, reusable: boolean, checkout?: string) => ({
    reference: 'PLSUB-1',
    status: 'success',
    amount: AGENT_MONTHLY_AMOUNT_KOBO,
    currency: 'NGN',
    paid_at: '2027-01-10T12:00:00.000Z',
    customer: { customer_code: 'CUS_1' },
    authorization: { authorization_code: 'AUTH_1', channel, reusable },
    metadata: {
      type: 'agent_subscription',
      tier: 'MONTHLY',
      agentProfileId: 'agent',
      userId: 'user',
      checkout,
    },
  });

  beforeEach(() => {
    jest.resetAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    tx.agentSubscriptionCheckout.findUnique.mockResolvedValue({
      agentProfileId: 'agent',
      reference: 'PLSUB-1',
      agentProfile: { userId: 'user' },
    });
    tx.subscriptionPayment.createMany.mockResolvedValue({ count: 1 });
    paystack.createSubscription.mockResolvedValue({
      subscription_code: 'SUB_1',
      email_token: 'token',
    });
  });

  it('renews a card from the day the paid month ends, not straight away', async () => {
    await service.handleSubscriptionChargeSuccess(
      payment('card', true, 'any_method'),
    );
    expect(paystack.createSubscription).toHaveBeenCalledWith({
      customer: 'CUS_1',
      plan: 'PLN_agent',
      authorization: 'AUTH_1',
      start_date: '2027-02-10T12:00:00.000Z',
    });
    expect(prisma.agentProfile.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ paystackSubscriptionCode: 'SUB_1' }),
      }),
    );
  });

  it.each([
    ['bank_transfer', false],
    ['ussd', false],
    ['bank', true],
    ['card', false],
  ])(
    'gives a month without renewal for %s (reusable: %s)',
    async (channel, reusable) => {
      await service.handleSubscriptionChargeSuccess(
        payment(channel, reusable, 'any_method'),
      );
      expect(tx.agentProfile.updateMany).toHaveBeenCalled();
      expect(paystack.createSubscription).not.toHaveBeenCalled();
    },
  );

  it('leaves older card checkouts to Paystack, which already renews them', async () => {
    await service.handleSubscriptionChargeSuccess(payment('card', true));
    expect(tx.agentProfile.updateMany).toHaveBeenCalled();
    expect(paystack.createSubscription).not.toHaveBeenCalled();
  });

  it('starts one renewal when Paystack reports the same payment twice', async () => {
    const paid = payment('card', true, 'any_method');
    await service.handleSubscriptionChargeSuccess(paid);
    tx.agentSubscriptionCheckout.findUnique.mockResolvedValue(null);
    await service.handleSubscriptionChargeSuccess(paid);
    expect(paystack.createSubscription).toHaveBeenCalledTimes(1);
  });

  it('keeps the paid month when the renewal cannot be set up', async () => {
    paystack.createSubscription.mockRejectedValue(new Error('down'));
    await expect(
      service.handleSubscriptionChargeSuccess(
        payment('card', true, 'any_method'),
      ),
    ).resolves.toBeUndefined();
    expect(tx.agentProfile.updateMany).toHaveBeenCalled();
  });
});

describe('opening the agent checkout', () => {
  const open = async (transaction?: object) => {
    const tx = {
      $queryRaw: jest.fn(),
      agentProfile: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'agent',
          user: {
            email: 'ada@example.com',
            emailVerifiedAt: new Date(),
            isActive: true,
          },
          subscriptionCheckout: transaction
            ? { reference: 'OLD', paymentUrl: 'old-link' }
            : null,
        }),
      },
      agentSubscriptionCheckout: { upsert: jest.fn() },
    };
    const paystack = {
      verifyTransactionRaw: jest.fn().mockResolvedValue(transaction),
      fetchPlan: jest.fn().mockResolvedValue({
        amount: AGENT_MONTHLY_AMOUNT_KOBO,
        currency: 'NGN',
        interval: 'monthly',
      }),
      initializeSubscriptionTransaction: jest
        .fn()
        .mockResolvedValue({ authorization_url: 'new-link' }),
    };
    const service = Object.create(AgentsService.prototype);
    service.prisma = { $transaction: (run: any) => run(tx) };
    service.paystackService = paystack;
    service.configService = config;
    const result = await service.initializeSubscriptionCheckout('user', false);
    return { url: result.paymentUrl, paystack };
  };
  const link = (checkout?: string, status = 'abandoned') => ({
    status,
    amount: AGENT_MONTHLY_AMOUNT_KOBO,
    metadata: { checkout },
  });

  it('only offers bank transfer', async () => {
    const { url, paystack } = await open();
    expect(url).toBe('new-link');
    const [sent] = paystack.initializeSubscriptionTransaction.mock.calls[0];
    expect(sent).not.toHaveProperty('plan');
    expect(sent.channels).toEqual(['bank_transfer']);
  });

  it('replaces an unused link that still offers a card', async () => {
    expect((await open(link())).url).toBe('new-link');
    expect((await open(link('any_method'))).url).toBe('new-link');
  });

  it('reuses a current link, and one with a payment in progress', async () => {
    expect((await open(link('bank_transfer'))).url).toBe('old-link');
    expect((await open(link(undefined, 'pending'))).url).toBe('old-link');
  });
});
