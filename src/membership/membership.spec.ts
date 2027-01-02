import { Reflector } from '@nestjs/core';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { MarketplaceVendorController } from '../marketplace/vendor.controller';
import {
  ALLOW_UNPAID_MEMBER,
  AllowUnpaidMember,
  MEMBERSHIP_AMOUNT_KOBO,
  needsMembership,
  oneMonthAfter,
} from './membership';
import { MembershipRemindersService } from './membership-reminders.service';
import { MembershipService } from './membership.service';

const DAY = 24 * 60 * 60 * 1000;

describe('who pays', () => {
  it('asks buyers and sellers, never agents, admins or active staff', () => {
    const asks = (role: string, staffProfile?: { active: boolean } | null) =>
      needsMembership({ role: role as any, staffProfile });
    expect(asks('BUYER')).toBe(true);
    expect(asks('VENDOR', null)).toBe(true);
    expect(asks('AGENT')).toBe(false);
    expect(asks('ADMIN')).toBe(false);
    expect(asks('BUYER', { active: true })).toBe(false);
    expect(asks('BUYER', { active: false })).toBe(true);
  });

  it('ends a month on the last day when the next month is shorter', () => {
    expect(
      oneMonthAfter(new Date('2027-01-31T10:00:00Z')).toISOString(),
    ).toBe('2027-02-28T10:00:00.000Z');
  });
});

describe('guards', () => {
  const unpaid = { id: 'u', role: 'BUYER', needsMembership: true };
  const web = {};
  const iphoneOrOldApp = { 'x-client-platform': 'mobile' };
  const android = { ...iphoneOrOldApp, 'x-membership': '1' };
  class Routes {
    closed() {}
    @AllowUnpaidMember()
    open() {}
  }
  const ctx = (headers: object, method = 'GET', route = 'closed') =>
    ({
      getHandler: () => (Routes.prototype as any)[route],
      getClass: () => Routes,
      switchToHttp: () => ({ getRequest: () => ({ headers, method }) }),
    }) as any;
  const must = new JwtAuthGuard(new Reflector());
  const may = new OptionalJwtAuthGuard(new Reflector());
  const code = (run: () => unknown) => {
    try {
      run();
      return 'allowed';
    } catch (e: any) {
      return e.getResponse().code;
    }
  };

  it('stops an unpaid account on the website and new Android app only', () => {
    const at = (h: object) =>
      code(() => must.handleRequest(null, unpaid as any, null, ctx(h)));
    expect(at(web)).toBe('MEMBERSHIP_REQUIRED');
    expect(at(android)).toBe('MEMBERSHIP_REQUIRED');
    expect(at(iphoneOrOldApp)).toBe('allowed');
  });

  it('lets paid accounts and marked routes through', () => {
    const paid = { ...unpaid, membershipUntil: new Date(Date.now() + DAY) };
    const ended = { ...unpaid, membershipUntil: new Date(Date.now() - DAY) };
    const at = (user: any, route?: string) =>
      code(() => must.handleRequest(null, user, null, ctx(web, 'GET', route)));
    expect(at(paid)).toBe('allowed');
    expect(at(ended)).toBe('MEMBERSHIP_REQUIRED');
    expect(at(unpaid, 'open')).toBe('allowed');
  });

  it('browses as a visitor until they try to do something', () => {
    expect(may.handleRequest(null, unpaid, null, ctx(web))).toBeUndefined();
    expect(
      code(() => may.handleRequest(null, unpaid, null, ctx(web, 'POST'))),
    ).toBe('MEMBERSHIP_REQUIRED');
    expect(may.handleRequest(null, unpaid, null, ctx(web, 'POST', 'open'))).toBe(
      unpaid,
    );
    expect(may.handleRequest(null, unpaid, null, ctx(iphoneOrOldApp))).toBe(
      unpaid,
    );
  });
});

it('lets an unpaid seller finish sales but not run the store', () => {
  const proto = MarketplaceVendorController.prototype;
  const open = Object.getOwnPropertyNames(proto).filter((name) =>
    Reflect.getMetadata(ALLOW_UNPAID_MEMBER, (proto as any)[name]),
  );
  expect(open.sort()).toEqual([
    'earnings',
    'getStore',
    'listOrders',
    'listProducts',
    'markDelivered',
  ]);
});

describe('paying', () => {
  // One account held in memory, so a second call sees what the first saved.
  const setup = (over: any = {}) => {
    const user = {
      id: 'u',
      role: 'BUYER',
      email: 'ada@example.com',
      emailVerifiedAt: new Date(),
      staffProfile: null,
      membership: null as any,
      ...over,
    };
    const payments: any[] = [];
    const db: any = {
      $queryRaw: jest.fn(async () => [{ id: 'u' }]),
      $transaction: (fn: any) => fn(db),
      user: { findUniqueOrThrow: async () => user },
      membership: {
        findUnique: async () => user.membership,
        upsert: async ({ create, update }: any) => {
          user.membership = user.membership
            ? { ...user.membership, ...update }
            : { paidUntil: null, ...create };
        },
      },
      membershipPayment: {
        createMany: async ({ data }: any) => {
          if (payments.some((p) => p.paystackRef === data.paystackRef))
            return { count: 0 };
          payments.push(data);
          return { count: 1 };
        },
      },
    };
    const paystack = {
      verifyTransactionRaw: jest.fn(),
      initializeSubscriptionTransaction: jest.fn(async () => ({
        authorization_url: 'https://checkout.paystack.com/x',
      })),
      buildMobileReturnUrl: (u: string) => `https://api/return?to=${u}`,
    };
    const service = new MembershipService(
      db,
      paystack as any,
      { get: () => 'https://propertyloop.ng' } as any,
    );
    return { user, payments, paystack, service };
  };
  const charge = (over: object = {}) => ({
    status: 'success',
    amount: MEMBERSHIP_AMOUNT_KOBO,
    currency: 'NGN',
    reference: 'PLMEM-1',
    paid_at: '2027-01-10T09:00:00.000Z',
    metadata: { type: 'membership', userId: 'u' },
    ...over,
  });

  it('opens a ₦5,000 bank transfer page and reuses it until it is paid', async () => {
    const { service, paystack, user } = setup();
    const first = await service.checkout('u', false);
    expect(paystack.initializeSubscriptionTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 500_000,
        channels: ['bank_transfer'],
        metadata: { type: 'membership', userId: 'u' },
        callback_url: `https://propertyloop.ng/membership/callback?ref=${first.reference}`,
      }),
    );
    paystack.verifyTransactionRaw.mockResolvedValue({
      status: 'abandoned',
      amount: 500_000,
    });
    expect(await service.checkout('u', false)).toEqual(first);
    expect(user.membership.checkoutReference).toBe(first.reference);
  });

  it('turns away staff, agents, unconfirmed emails and months not near the end', async () => {
    const tries = [
      { role: 'AGENT' },
      { staffProfile: { active: true } },
      { emailVerifiedAt: null },
      { membership: { paidUntil: new Date(Date.now() + 10 * DAY) } },
    ];
    for (const over of tries)
      await expect(setup(over).service.checkout('u', false)).rejects.toThrow();
    const nearEnd = { membership: { paidUntil: new Date(Date.now() + DAY) } };
    await expect(
      setup(nearEnd).service.checkout('u', true),
    ).resolves.toHaveProperty('paymentUrl');
  });

  it('adds one month per payment, even when told twice', async () => {
    const { service, user, payments } = setup({
      membership: {
        paidUntil: null,
        checkoutReference: 'PLMEM-1',
        checkoutUrl: 'x',
      },
    });
    await service.recordPayment(charge());
    await service.recordPayment(charge());
    expect(payments).toHaveLength(1);
    expect(user.membership).toMatchObject({
      paidUntil: new Date('2027-02-10T09:00:00.000Z'),
      checkoutReference: null,
    });
    // Paid early: the next month follows on from this one.
    await service.recordPayment(
      charge({ reference: 'PLMEM-2', paid_at: '2027-02-08T09:00:00.000Z' }),
    );
    expect(user.membership.paidUntil).toEqual(
      new Date('2027-03-10T09:00:00.000Z'),
    );
  });

  it('counts a transfer that lands after its page was replaced', async () => {
    const { service, user } = setup({
      membership: {
        paidUntil: null,
        checkoutReference: 'PLMEM-new',
        checkoutUrl: 'x',
      },
    });
    await service.recordPayment(charge());
    expect(user.membership.paidUntil).not.toBeNull();
    expect(user.membership.checkoutReference).toBe('PLMEM-new');
  });

  it('ignores unpaid, short, foreign or other payments', async () => {
    const { service, payments } = setup();
    for (const over of [
      { status: 'failed' },
      { amount: 100 },
      { currency: 'USD' },
      { metadata: { type: 'brand_ad', userId: 'u' } },
    ])
      await service.recordPayment(charge(over));
    expect(payments).toHaveLength(0);
  });

  it("won't confirm someone else's payment", async () => {
    const { service, paystack } = setup();
    paystack.verifyTransactionRaw.mockResolvedValue(
      charge({ metadata: { type: 'membership', userId: 'other' } }),
    );
    await expect(service.verify('u', 'PLMEM-1')).rejects.toThrow();
  });
});

describe('reminder email', () => {
  const now = new Date('2027-02-01T12:00:00.000Z');
  const setup = (user: object = {}) => {
    const row: any = {
      userId: 'u',
      paidUntil: new Date(now.getTime() + 2 * DAY),
      reminderFor: null,
      user: {
        email: 'ada@example.com',
        name: '<b>Ada</b>',
        role: 'VENDOR',
        staffProfile: null,
        ...user,
      },
    };
    const send = jest.fn().mockResolvedValue({ data: { id: '1' } });
    const membership = {
      findMany: async () => [{ ...row }],
      updateMany: async ({ where, data }: any) => {
        if (where.OR && row.reminderFor) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    };
    const service = new MembershipRemindersService(
      { membership } as any,
      { sendEmail: send } as any,
      { get: () => 'https://propertyloop.ng' } as any,
    );
    return { service, send, row };
  };

  it('goes out once, with the date, the price and the link', async () => {
    const { service, send } = setup();
    expect(await service.run(now)).toBe(1);
    expect(await service.run(now)).toBe(0);
    const [mail] = send.mock.calls[0];
    expect(mail.subject).toContain('3 February');
    expect(mail.text).toContain('₦5,000');
    expect(mail.html).toContain(
      'https://propertyloop.ng/login?redirect=/membership',
    );
    expect(mail.html).not.toContain('<b>Ada</b>');
  });

  it('skips staff, and tries again after a failure', async () => {
    const staff = setup({ staffProfile: { active: true } });
    expect(await staff.service.run(now)).toBe(0);
    const { service, send, row } = setup();
    send.mockResolvedValueOnce({ error: { message: 'down' } });
    expect(await service.run(now)).toBe(0);
    expect(row.reminderFor).toBeNull();
    expect(await service.run(now)).toBe(1);
  });
});
