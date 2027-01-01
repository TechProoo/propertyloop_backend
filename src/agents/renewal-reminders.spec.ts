import { AGENT_MONTHLY_AMOUNT_KOBO } from './agent-subscription';
import { AgentsService } from './agents.service';
import { RenewalRemindersService } from './renewal-reminders.service';
import { PaymentsService } from '../payments/payments.service';

const HOUR = 60 * 60 * 1000;
const now = new Date('2027-02-01T12:00:00.000Z');
const inHours = (hours: number) => new Date(now.getTime() + hours * HOUR);

describe('renewal reminder emails', () => {
  const agent = (over: object = {}) => ({
    id: 'agent',
    subscriptionTier: 'MONTHLY',
    subscriptionStatus: 'ACTIVE',
    subscriptionRenewsAt: inHours(60),
    paystackSubscriptionCode: null,
    renewalReminderFor: null as Date | null,
    user: { email: 'ada@example.com', name: '<b>Ada</b>' },
    ...over,
  });

  // A stand-in for the one row, so a claim behaves as it does in Postgres.
  const setup = (row = agent(), env: string | undefined = 'production') => {
    const send = jest.fn().mockResolvedValue({ data: { id: '1' } });
    const agentProfile = {
      findMany: jest.fn(async () => [{ ...row }]),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const claimed = row.renewalReminderFor?.getTime();
        if (where.OR && claimed === row.subscriptionRenewsAt.getTime())
          return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
    };
    const make = () =>
      new RenewalRemindersService(
        { agentProfile } as any,
        { sendEmail: send } as any,
        {
          get: (key: string) =>
            key === 'FRONTEND_URL' ? 'https://propertyloop.ng' : env,
        } as any,
      );
    return { send, agentProfile, row, make, service: make() };
  };

  it('says when the plan ends, what to pay and where', async () => {
    const { service, send } = setup();
    expect(await service.run(now)).toBe(1);
    const [mail] = send.mock.calls[0];
    expect(mail.to).toBe('ada@example.com');
    expect(mail.subject).toContain('4 February');
    expect(mail.text).toContain('₦5,000');
    expect(mail.html).toContain(
      'href="https://propertyloop.ng/login?redirect=/agent-dashboard/subscription"',
    );
    expect(mail.html).not.toContain('<b>Ada</b>');
  });

  it('sends one email per paid month, then another for the next', async () => {
    const { service, send, row } = setup();
    await service.run(now);
    await service.run(now);
    expect(send).toHaveBeenCalledTimes(1);
    row.subscriptionRenewsAt = inHours(61);
    await service.run(now);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('sends one email when two servers overlap', async () => {
    const { make, send } = setup();
    await Promise.all([make().run(now), make().run(now)]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('skips a card that renews itself, but not one with renewal off', async () => {
    const card = { paystackSubscriptionCode: 'SUB_1' };
    expect(await setup(agent(card)).service.run(now)).toBe(0);
    expect(
      await setup(
        agent({ ...card, subscriptionStatus: 'CANCELLED' }),
      ).service.run(now),
    ).toBe(1);
  });

  it('tries again after the mail service refuses', async () => {
    const { service, send } = setup();
    send.mockResolvedValueOnce({ error: { message: 'rate limit' } });
    expect(await service.run(now)).toBe(0);
    expect(await service.run(now)).toBe(1);
  });

  it('never runs on a developer machine', () => {
    const { service, agentProfile } = setup(agent(), '');
    service.onApplicationBootstrap();
    expect(agentProfile.findMany).not.toHaveBeenCalled();
  });
});

describe('paying before the month ends', () => {
  beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(now.getTime()));
  afterEach(() => jest.restoreAllMocks());

  const checkout = (over: object) => {
    const service = Object.create(AgentsService.prototype);
    const tx = {
      $queryRaw: jest.fn(),
      agentProfile: {
        findUnique: async () => ({
          id: 'agent',
          subscriptionTier: 'MONTHLY',
          subscriptionStatus: 'ACTIVE',
          paystackSubscriptionCode: null,
          user: { email: 'a@b.c', emailVerifiedAt: now, isActive: true },
          ...over,
        }),
      },
      agentSubscriptionCheckout: { upsert: jest.fn() },
    };
    service.prisma = { $transaction: (run: any) => run(tx) };
    service.configService = { get: () => 'https://propertyloop.ng' };
    service.paystackService = {
      fetchPlan: async () => ({
        amount: AGENT_MONTHLY_AMOUNT_KOBO,
        currency: 'NGN',
        interval: 'monthly',
      }),
      initializeSubscriptionTransaction: async () => ({
        authorization_url: 'link',
      }),
    };
    return service.initializeSubscriptionCheckout('user', false);
  };

  it('opens checkout in the last three days only', async () => {
    await expect(
      checkout({ subscriptionRenewsAt: inHours(71) }),
    ).resolves.toMatchObject({ paymentUrl: 'link' });
    await expect(
      checkout({ subscriptionRenewsAt: inHours(73) }),
    ).rejects.toThrow('has not ended');
  });

  it('does not let a card that renews itself pay twice', async () => {
    await expect(
      checkout({
        subscriptionRenewsAt: inHours(24),
        paystackSubscriptionCode: 'SUB_1',
      }),
    ).rejects.toThrow('has not ended');
  });

  it.each([
    ['early, from the day the month ends', inHours(48), '2027-03-03'],
    ['late, from the day they pay', inHours(-240), '2027-03-01'],
  ])('adds a full month when paid %s', async (_, renewsAt, until) => {
    const tx = {
      $queryRaw: jest.fn(),
      agentSubscriptionCheckout: {
        findUnique: async () => ({
          agentProfileId: 'agent',
          reference: 'R',
          agentProfile: {
            userId: 'user',
            subscriptionTier: 'MONTHLY',
            subscriptionStatus: 'ACTIVE',
            subscriptionRenewsAt: renewsAt,
          },
        }),
        delete: jest.fn(),
      },
      subscriptionPayment: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      agentProfile: { updateMany: jest.fn() },
    };
    const payments = new PaymentsService(
      { $transaction: (run: any) => run(tx) } as any,
      {} as any,
      { get: () => undefined } as any,
      {} as any,
    );
    await payments.handleSubscriptionChargeSuccess({
      reference: 'R',
      status: 'success',
      amount: AGENT_MONTHLY_AMOUNT_KOBO,
      currency: 'NGN',
      paid_at: now.toISOString(),
      metadata: {
        type: 'agent_subscription',
        tier: 'MONTHLY',
        agentProfileId: 'agent',
        userId: 'user',
        checkout: 'bank_transfer',
      },
    });
    const { data } = tx.agentProfile.updateMany.mock.calls[0][0];
    expect(data.subscriptionRenewsAt.toISOString().slice(0, 10)).toBe(until);
  });
});
