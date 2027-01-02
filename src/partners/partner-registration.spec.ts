import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { MailService } from '../mail/mail.service';
import { bearer, createHttpApp, sessionUser } from '../testing/http-app';
import { PartnersController } from './partners.controller';
import { PartnersService } from './partners.service';

describe('POST /partners/register', () => {
  let app: INestApplication;
  let users: any[];
  let partners: any[];
  const sendEmail = jest.fn(async () => ({}));

  const prisma: any = {
    user: {
      findUnique: async ({ where }: any) =>
        users.find((u) => u.id === where.id || u.email === where.email) ?? null,
      update: async ({ where, data }: any) =>
        Object.assign(
          users.find((u) => u.id === where.id),
          data,
        ),
      create: async ({ data }: any) => {
        const user = { id: 'new', ...data };
        users.push(user);
        return user;
      },
    },
    agentProfile: { findUnique: async () => null, create: async () => ({}) },
    agentPartner: {
      findUnique: async () => null,
      create: async ({ data }: any) => {
        partners.push(data);
        return data;
      },
    },
    $transaction: (run: any) => run(prisma),
  };

  beforeAll(async () => {
    app = await createHttpApp({
      controller: PartnersController,
      prisma,
      providers: [
        PartnersService,
        { provide: MailService, useValue: { sendEmail } },
      ],
    });
  });
  afterAll(() => app.close());
  beforeEach(() => {
    sendEmail.mockClear();
    partners = [];
    users = [
      // A buyer who has not paid can still become an agent.
      { ...sessionUser('victim', 'BUYER', 'victim@example.com'), membership: null },
      sessionUser('other', 'BUYER', 'other@example.com'),
      // An agent who has not paid for a subscription.
      sessionUser('agent', 'AGENT', 'agent@example.com'),
    ];
  });

  const register = (email: string, authorization?: string) => {
    const req = request(app.getHttpServer()).post('/partners/register');
    if (authorization) req.set('Authorization', authorization);
    return req.send({
      fullName: 'Ada Obi',
      whatsapp: '08031234567',
      email,
      password: 'Passw0rdX',
      consentedToTerms: true,
      accountNumber: '9999999999',
      bankCode: '058',
    });
  };
  const expectNothingChanged = () => {
    expect(users.find((u) => u.id === 'victim').role).toBe('BUYER');
    expect(partners).toEqual([]);
    expect(sendEmail).not.toHaveBeenCalled();
  };

  it("refuses a stranger using somebody else's email", async () => {
    const res = await register('Victim@Example.com');
    expect(res.status).toBe(409);
    expect(res.body.message).toContain('Sign in to that account first');
    expectNothingChanged();
  });

  it('refuses a user signed in to a different account', async () => {
    const res = await register('victim@example.com', bearer('other'));
    expect(res.status).toBe(409);
    expectNothingChanged();
  });

  it('answers 401 to an expired session, so the client refreshes', async () => {
    const res = await register('victim@example.com', bearer('victim', -10));
    expect(res.status).toBe(401);
    expectNothingChanged();
  });

  it('upgrades a buyer who is signed in to that account', async () => {
    const res = await register('victim@example.com', bearer('victim'));
    expect(res.status).toBe(201);
    expect(users.find((u) => u.id === 'victim').role).toBe('AGENT');
    expect(partners).toEqual([expect.objectContaining({ userId: 'victim' })]);
  });

  it('lets a signed-in agent join without a subscription', async () => {
    const res = await register('agent@example.com', bearer('agent'));
    expect(res.status).toBe(201);
    expect(partners[0].userId).toBe('agent');
  });

  it('still needs no account at all for a new email', async () => {
    const res = await register('new@example.com');
    expect(res.status).toBe(201);
    expect(partners[0].userId).toBe('new');
  });
});
