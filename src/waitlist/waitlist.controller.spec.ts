import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { MailService } from '../mail/mail.service';
import { bearer, createHttpApp, sessionUser } from '../testing/http-app';
import { WaitlistController } from './waitlist.controller';
import { WaitlistService } from './waitlist.service';

describe('WaitlistController access', () => {
  let app: INestApplication;
  const entry = {
    id: 'w1',
    first_name: 'Ada',
    last_name: 'Obi',
    email: 'Ada@Example.com',
    phone: '08030000000',
    type: 'REAL_ESTATE_AGENT',
    created_at: new Date('2026-01-01'),
  };
  const users: Record<string, object> = {
    admin: sessionUser('admin', 'ADMIN', 'admin@example.com'),
    buyer: sessionUser('buyer', 'BUYER', 'buyer@example.com'),
    // No subscription, as every agent is at the moment they finish signup.
    ada: sessionUser('ada', 'AGENT', 'ada@example.com'),
  };
  const update = jest.fn(async ({ data }: any) => ({ ...entry, ...data }));
  const prisma = {
    user: { findUnique: async ({ where }: any) => users[where.id] ?? null },
    waitlistEntry: {
      findMany: async () => [entry],
      findUnique: async ({ where }: any) => (where.id === 'w1' ? entry : null),
      update,
    },
  };

  beforeAll(async () => {
    app = await createHttpApp({
      controller: WaitlistController,
      prisma,
      providers: [WaitlistService, { provide: MailService, useValue: {} }],
    });
  });
  afterAll(() => app.close());
  beforeEach(() => update.mockClear());

  const call = (method: 'get' | 'patch', path: string, userId?: string) => {
    const req = request(app.getHttpServer())[method](path);
    return userId ? req.set('Authorization', bearer(userId)) : req;
  };

  describe.each(['/waitlist', '/waitlist/export'])('GET %s', (path) => {
    it('is closed to strangers and ordinary users', async () => {
      const anonymous = await call('get', path);
      const buyer = await call('get', path, 'buyer');
      expect([anonymous.status, buyer.status]).toEqual([401, 403]);
      expect(anonymous.text + buyer.text).not.toContain(entry.phone);
    });

    it('is open to an admin', async () => {
      const res = await call('get', path, 'admin');
      expect(res.status).toBe(200);
      expect(res.text).toContain(entry.phone);
    });
  });

  describe('PATCH /waitlist/:id/activate', () => {
    const path = '/waitlist/w1/activate';

    it('refuses strangers and other users', async () => {
      expect((await call('patch', path)).status).toBe(401);
      expect((await call('patch', path, 'buyer')).status).toBe(403);
      expect(update).not.toHaveBeenCalled();
    });

    it('lets a brand-new agent activate their own entry', async () => {
      const res = await call('patch', path, 'ada');
      expect(res.status).toBe(200);
      expect(res.body.activated).toBe(true);
    });

    it('404s for an unknown entry', async () => {
      const res = await call('patch', '/waitlist/nope/activate', 'ada');
      expect(res.status).toBe(404);
    });
  });
});
