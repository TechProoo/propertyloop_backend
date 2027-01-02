import { AuthService } from './auth.service';

describe('email an agent gets after confirming their address', () => {
  const later = new Date(Date.now() + 86_400_000);

  async function confirm(user: object) {
    const sent: any[] = [];
    const prisma = {
      emailVerificationToken: {
        findUnique: async () => ({ id: 't1', userId: 'u1', expiresAt: later }),
        update: async () => ({}),
      },
      user: {
        update: async () => ({
          email: 'ada@example.com',
          name: '<b>Ada</b>',
          agentProfile: null,
          ...user,
        }),
      },
      $transaction: (all: Promise<unknown>[]) => Promise.all(all),
    };
    const service = new AuthService(
      prisma as any,
      {} as any,
      { get: () => 'https://propertyloop.ng' } as any,
      { sendEmail: async (mail: any) => void sent.push(mail) } as any,
    );
    // The website goes to the payment page exactly when this email is sent.
    expect(await service.verifyEmail('raw')).toEqual({
      success: true,
      needsPlan: sent.length > 0,
      // Buyers and sellers pay on their own page and get no email: they may
      // have joined in the iPhone app, which doesn't charge them.
      needsMembership: (user as any).role !== 'AGENT',
    });
    return sent;
  }

  const plan = (subscriptionRenewsAt: Date | null) => ({
    subscriptionTier: 'MONTHLY',
    subscriptionStatus: 'ACTIVE',
    subscriptionRenewsAt,
  });

  it('sends an unpaid agent the link and the price', async () => {
    const [mail, ...more] = await confirm({ role: 'AGENT' });
    expect(more).toHaveLength(0);
    expect(mail.to).toBe('ada@example.com');
    expect(mail.html).toContain('href="https://propertyloop.ng/agent-access"');
    expect(mail.text).toContain('₦5,000');
    expect(mail.html).not.toContain('<b>Ada</b>');
  });

  it('writes again when the plan has run out', async () => {
    const past = new Date(Date.now() - 1000);
    expect(
      await confirm({ role: 'AGENT', agentProfile: plan(past) }),
    ).toHaveLength(1);
  });

  it('leaves everyone else alone', async () => {
    expect(await confirm({ role: 'BUYER' })).toHaveLength(0);
    expect(await confirm({ role: 'VENDOR' })).toHaveLength(0);
    expect(
      await confirm({ role: 'AGENT', agentProfile: plan(later) }),
    ).toHaveLength(0);
  });

  describe('asking for it again', () => {
    async function again(user: object) {
      const sent: any[] = [];
      const service = new AuthService(
        {
          user: {
            findUnique: async () => ({
              email: 'ada@example.com',
              name: 'Ada',
              role: 'AGENT',
              emailVerifiedAt: new Date(),
              agentProfile: null,
              ...user,
            }),
          },
        } as any,
        {} as any,
        { get: () => 'https://propertyloop.ng' } as any,
        { sendEmail: async (mail: any) => void sent.push(mail) } as any,
      );
      const { sent: said } = await service.resendAgentAccessEmail('u1');
      expect(said).toBe(sent.length === 1);
      return sent;
    }

    it('writes to an unpaid agent', async () => {
      const [mail] = await again({});
      expect(mail.to).toBe('ada@example.com');
      expect(mail.html).toContain(
        'href="https://propertyloop.ng/agent-access"',
      );
    });

    it('stays quiet for anyone it is not for', async () => {
      expect(await again({ role: 'BUYER' })).toHaveLength(0);
      expect(await again({ emailVerifiedAt: null })).toHaveLength(0);
      expect(await again({ agentProfile: plan(later) })).toHaveLength(0);
    });
  });
});
