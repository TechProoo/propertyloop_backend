import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { bearer, createHttpApp, sessionUser } from '../testing/http-app';
import { NotificationsService } from '../notifications/notifications.service';
import { HouseEnquiryService } from '../stock-alerts/house-enquiry.service';
import { MailService } from '../mail/mail.service';
import { RentalApplicationsController } from './rental-applications.controller';
import { RentalApplicationsService } from './rental-applications.service';

type Row = Record<string, any>;
const DAY = 24 * 60 * 60 * 1000;
const day = (ahead: number) =>
  new Date(Date.now() + ahead * DAY).toISOString().slice(0, 10);

const agent = (id: string): Row => ({
  ...sessionUser(id, 'AGENT', `${id}@example.com`),
  agentProfile: {
    subscriptionTier: 'PRO',
    subscriptionStatus: 'ACTIVE',
    subscriptionRenewsAt: new Date(Date.now() + 9 * DAY),
  },
});
const buyer = (id: string): Row => ({
  ...sessionUser(id, 'BUYER', `${id}@example.com`),
  phone: '08030000000',
});
const users: Record<string, Row> = {
  agent: agent('agent'),
  other: agent('other'),
  ada: buyer('ada'),
  bola: buyer('bola'),
};

let rows: Row[];
let listing: Row;

const hit = (value: any, want: any): boolean => {
  if (want === null || typeof want !== 'object') return value === want;
  return Object.entries(want).every(([op, x]: [string, any]) => {
    if (op === 'OR') return x.some((w: any) => hit(value, w));
    if (op === 'in') return x.includes(value);
    if (op === 'notIn') return !x.includes(value);
    if (op === 'not') return (value ?? null) !== x;
    return hit(value?.[op], x);
  });
};
const find = (where: Row): Row[] =>
  rows
    .map((r): Row => ({ ...r, listing: { ...listing, priceNaira: 0 } }))
    .filter((r) => hit(r, where));

const prisma: Row = {
  user: { findUnique: async ({ where }: Row) => users[where.id] ?? null },
  listing: {
    findUnique: async ({ where }: Row) =>
      where.id === listing.id ? { ...listing, agent: users.agent } : null,
  },
  rentalApplication: {
    findFirst: async ({ where }: Row) => find(where)[0] ?? null,
    findUnique: async ({ where }: Row) => find(where)[0] ?? null,
    findMany: async ({ where }: Row) => find(where),
    count: async ({ where }: Row) => find(where).length,
    create: async ({ data }: Row) => {
      rows.push({ id: `a${rows.length + 1}`, signedAt: null, ...data });
      return rows[rows.length - 1];
    },
    updateMany: async ({ where, data }: Row) => {
      const ids = find(where).map((r) => r.id);
      rows
        .filter((r) => ids.includes(r.id))
        .forEach((r) => Object.assign(r, data));
      return { count: ids.length };
    },
  },
};
const notify = jest.fn().mockResolvedValue(undefined);
const record = jest.fn();
const sendEmail = jest.fn().mockResolvedValue(undefined);

describe('Rental applications', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createHttpApp({
      controller: RentalApplicationsController,
      prisma,
      providers: [
        RentalApplicationsService,
        { provide: NotificationsService, useValue: { notify } },
        { provide: HouseEnquiryService, useValue: { record } },
        { provide: MailService, useValue: { sendEmail } },
      ],
    });
  });
  afterAll(() => app.close());
  beforeEach(() => {
    rows = [];
    listing = {
      id: 'l1',
      title: 'Yaba flat',
      type: 'RENT',
      status: 'ACTIVE',
      agentId: 'agent',
      priceNaira: BigInt(5_000_000),
    };
    jest.clearAllMocks();
  });

  const call = (
    method: 'get' | 'post',
    path: string,
    who?: string,
    body: object = {},
  ) => {
    const req = request(app.getHttpServer())[method](
      `/rental-applications${path}`,
    );
    if (who) req.set('Authorization', bearer(who));
    return method === 'post' ? req.send(body) : req;
  };
  const apply = (who?: string, extra: object = {}) =>
    call('post', '', who, {
      listingId: 'l1',
      leaseDuration: '1 year',
      startDate: day(20),
      ...extra,
    });

  it('records the listed rent, claims no payment, and tells the agent', async () => {
    const res = await apply('ada').expect(201);
    expect(res.body).toMatchObject({
      status: 'PENDING',
      escrowStatus: 'NONE',
      deposit: 5_000_000,
      serviceFee: 0,
      total: 5_000_000,
    });
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'agent', type: 'RENTAL_APPLIED' }),
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'APPLICATION', phone: '08030000000' }),
    );
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'agent@example.com' }),
    );
  });

  it('accepts what older apps send but ignores their amounts', async () => {
    const res = await apply('ada', {
      deposit: 1,
      agencyFee: 2,
      legalFee: 3,
      paymentMethod: 'CARD',
    }).expect(201);
    expect(res.body).toMatchObject({ total: 5_000_000, agencyFee: 0 });
    expect(rows[0].paymentMethod).toBeUndefined();
  });

  it('refuses closed homes, past dates, the agent and repeats', async () => {
    await apply('agent').expect(400);
    await apply('ada', { startDate: day(-3) }).expect(400);
    await apply(undefined).expect(400);
    listing.status = 'RENTED';
    await apply('ada').expect(400);
    listing.status = 'ACTIVE';
    listing.type = 'SALE';
    await apply('ada').expect(400);
    listing.type = 'RENT';
    await apply('ada').expect(201);
    await apply('ada').expect(409);
    await apply('bola').expect(201);
  });

  it('accepting tells the applicant and leaves others open', async () => {
    await apply('ada');
    await apply('bola');
    notify.mockClear();
    const res = await call('post', '/a1/accept', 'agent').expect(200);
    expect(res.body.status).toBe('ACTIVE');
    expect(rows[1].status).toBe('PENDING');
    expect(notify.mock.calls.map(([n]) => [n.userId, n.type])).toEqual([
      ['ada', 'RENTAL_ACCEPTED'],
    ]);
    await call('post', '/a1/accept', 'agent').expect(400);
    await call('post', '/a1/decline', 'agent').expect(200);
    await call('post', '/a1/decline', 'agent').expect(400);
  });

  it('only the agent answers, and only the applicant withdraws', async () => {
    await apply('ada');
    for (const who of ['ada', 'bola', 'other']) {
      await call('post', '/a1/accept', who).expect(403);
      await call('post', '/a1/decline', who).expect(403);
    }
    await call('post', '/a1/accept').expect(401);
    await call('post', '/a1/cancel', 'bola').expect(403);
    await call('get', '/a1', 'bola').expect(403);
    await call('get', '/a1', 'agent').expect(200);
    notify.mockClear();
    await call('post', '/a1/cancel', 'ada').expect(200);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'agent', type: 'RENTAL_WITHDRAWN' }),
    );
  });

  it('nobody can mark their own application paid or signed', async () => {
    await apply('ada');
    await call('post', '/a1/deposit-paid', 'ada').expect(404);
    await call('post', '/a1/sign', 'ada').expect(404);
  });

  it('shows older self-signed applications as still waiting', async () => {
    await apply('ada');
    Object.assign(rows[0], {
      status: 'ACTIVE',
      signedAt: new Date(),
      escrowStatus: 'RELEASED',
    });
    const { body } = await call('get', '/received', 'agent').expect(200);
    expect(body.items[0]).toMatchObject({
      status: 'PENDING',
      escrowStatus: 'NONE',
    });
    await call('post', '/a1/accept', 'agent').expect(200);
    const after = await call('get', '', 'ada').expect(200);
    expect(after.body.items[0].status).toBe('ACTIVE');
  });

  it('lists each side its own', async () => {
    await apply('ada');
    const total = async (path: string, who: string) =>
      (await call('get', path, who).expect(200)).body.total;
    expect(await total('/received', 'agent')).toBe(1);
    expect(await total('/received', 'other')).toBe(0);
    expect(await total('', 'ada')).toBe(1);
    expect(await total('', 'bola')).toBe(0);
  });
});
