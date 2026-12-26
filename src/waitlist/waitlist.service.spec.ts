import { WaitlistService } from './waitlist.service';

describe('WaitlistService invite links', () => {
  const entry = {
    id: 'w1',
    first_name: 'Ada',
    last_name: 'Obi',
    email: 'ada@example.com',
    phone: '08030000000',
    location: null,
    type: 'REAL_ESTATE_AGENT',
    activated: false,
  };
  const prisma = { waitlistEntry: { findUnique: async () => entry } };
  const service = new WaitlistService(prisma as any, {} as any);

  it('prefills onboarding from a token it issued', async () => {
    await expect(
      service.prefillFromToken(service.generateToken(entry)),
    ).resolves.toMatchObject({
      wlId: 'w1',
      name: 'Ada Obi',
      email: 'ada@example.com',
      role: 'agent',
    });
  });

  it('refuses a token it did not issue', async () => {
    await expect(service.prefillFromToken('nonsense')).rejects.toThrow(
      'Invalid or expired waitlist token',
    );
  });
});
