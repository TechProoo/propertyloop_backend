import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import type { App } from 'supertest/types';
import { bearer, createHttpApp, sessionUser } from '../testing/http-app';
import { NotificationsService } from '../notifications/notifications.service';
import { HouseEnquiryService } from '../stock-alerts/house-enquiry.service';
import { MailService } from '../mail/mail.service';
import { ShortletBookingsController } from './shortlet-bookings.controller';
import { ShortletBookingsService } from './shortlet-bookings.service';
import { stayDay, stayLabel } from './stay-dates';

type Row = Record<string, any>;

const DAY = 24 * 60 * 60 * 1000;
const day = (ahead: number) =>
  new Date(stayDay(new Date()).getTime() + ahead * DAY)
    .toISOString()
    .slice(0, 10);

const agent = (id: string): Row => ({
  ...sessionUser(id, 'AGENT', `${id}@example.com`),
  agentProfile: {
    subscriptionTier: 'PRO',
    subscriptionStatus: 'ACTIVE',
    subscriptionRenewsAt: new Date(Date.now() + 9 * DAY),
  },
});
const users: Record<string, Row> = {
  host: agent('host'),
  other: agent('other'),
  guest: {
    ...sessionUser('guest', 'BUYER', 'guest@example.com'),
    phone: '08030000000',
  },
  second: {
    ...sessionUser('second', 'BUYER', 'second@example.com'),
    phone: '08030000001',
  },
};

let bookings: Row[];
let listing: Row;

const hit = (value: any, want: any): boolean => {
  if (want === null || typeof want !== 'object') return value === want;
  return Object.entries(want).every(([op, x]: [string, any]) =>
    op === 'in'
      ? x.includes(value)
      : op === 'not'
        ? value !== x
        : op === 'lt'
          ? value < x
          : op === 'gt'
            ? value > x
            : hit(value?.[op], x),
  );
};
const withListing = (b: Row): Row => ({ ...b, listing });
const find = (where: Row) =>
  bookings.filter((b) => hit(withListing(b), where)).map(withListing);

const prisma: Row = {
  user: {
    findUnique: ({ where }: Row) => Promise.resolve(users[where.id] ?? null),
  },
  listing: {
    findUnique: ({ where }: Row) =>
      Promise.resolve(
        where.id === listing.id ? { ...listing, agent: users.host } : null,
      ),
  },
  shortletBooking: {
    findFirst: ({ where }: Row) => Promise.resolve(find(where)[0] ?? null),
    findUnique: ({ where }: Row) => Promise.resolve(find(where)[0] ?? null),
    findMany: ({ where, select }: Row) =>
      Promise.resolve(
        find(where).map((b) =>
          select
            ? Object.fromEntries(Object.keys(select).map((k) => [k, b[k]]))
            : b,
        ),
      ),
    count: ({ where }: Row) => Promise.resolve(find(where).length),
    create: ({ data }: Row) => {
      const row = { id: `b${bookings.length + 1}`, ...data };
      bookings.push(row);
      return Promise.resolve(withListing(row));
    },
    updateMany: ({ where, data }: Row) => {
      const ids = find(where).map((b) => b.id);
      bookings
        .filter((b) => ids.includes(b.id))
        .forEach((b) => Object.assign(b, data));
      return Promise.resolve({ count: ids.length });
    },
  },
  $queryRaw: jest.fn().mockResolvedValue([]),
  $transaction: (run: (tx: Row) => Promise<unknown>) => run(prisma),
};

const notify = jest.fn().mockResolvedValue(undefined);
const record = jest.fn();
const sendEmail = jest.fn().mockResolvedValue(undefined);

describe('Shortlet bookings', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    app = await createHttpApp({
      controller: ShortletBookingsController,
      prisma,
      providers: [
        ShortletBookingsService,
        { provide: NotificationsService, useValue: { notify } },
        { provide: HouseEnquiryService, useValue: { record } },
        { provide: MailService, useValue: { sendEmail } },
      ],
    });
  });
  afterAll(() => app.close());

  beforeEach(() => {
    bookings = [];
    listing = {
      id: 'l1',
      title: 'Lekki loft',
      type: 'SHORTLET',
      status: 'ACTIVE',
      agentId: 'host',
      priceNaira: 100000n as unknown,
    };
    jest.clearAllMocks();
    // JSON cannot carry the BigInt price; real responses select around it.
    (BigInt.prototype as any).toJSON = function () {
      return Number(this);
    };
  });
  afterAll(() => {
    delete (BigInt.prototype as any).toJSON;
  });

  const post = (path: string, who?: string, body: object = {}) => {
    const req = request(app.getHttpServer()).post(`/shortlet-bookings${path}`);
    if (who) req.set('Authorization', bearer(who));
    return req.send(body);
  };
  const get = (path: string, who?: string) => {
    const req = request(app.getHttpServer()).get(`/shortlet-bookings${path}`);
    return who ? req.set('Authorization', bearer(who)) : req;
  };
  const ask = (from: number, to: number, who = 'guest', extra: object = {}) =>
    post('', who, {
      listingId: 'l1',
      guests: 2,
      checkIn: day(from),
      checkOut: day(to),
      ...extra,
    });

  it('saves a request, claims no payment, and tells the host', async () => {
    const res = await ask(5, 8).expect(201);
    expect(res.body).toMatchObject({
      status: 'PENDING',
      escrowStatus: 'NONE',
      nights: 3,
      subtotal: 300000,
      serviceFee: 0,
      total: 300000,
    });
    expect(res.body.escrowId).toBeUndefined();
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'host', type: 'STAY_REQUESTED' }),
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'STAY', phone: '08030000000' }),
    );
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'host@example.com' }),
    );
  });

  it('still books when the email fails', async () => {
    sendEmail.mockRejectedValueOnce(new Error('down'));
    await ask(5, 8).expect(201);
  });

  it('escapes what a guest types before it goes in an email', async () => {
    await ask(5, 8, 'guest', { guestName: '<a href="x">hi</a>' }).expect(201);
    expect(sendEmail.mock.calls[0][0].html).not.toContain('<a');
  });

  it('takes a signed-out guest who leaves a name and number', async () => {
    const dates = {
      listingId: 'l1',
      guests: 1,
      checkIn: day(5),
      checkOut: day(6),
    };
    await post('', undefined, dates).expect(400);
    await post('', undefined, {
      ...dates,
      guestName: 'Ada',
      guestPhone: '0803',
    }).expect(201);
  });

  it('refuses bad dates, closed listings and the host', async () => {
    await ask(-1, 3).expect(400);
    await ask(5, 5).expect(400);
    await ask(5, 96).expect(400);
    await ask(5, 8, 'host').expect(400);
    listing.status = 'PAUSED';
    await ask(5, 8).expect(400);
    listing.status = 'ACTIVE';
    listing.type = 'RENT';
    await ask(5, 8).expect(400);
    expect(bookings).toHaveLength(0);
  });

  it('allows checking in today', () => ask(0, 1).expect(201));

  it('reads the day from older apps that send Lagos midnight', async () => {
    const lagos = (d: string) =>
      new Date(new Date(d).getTime() - 60 * 60 * 1000).toISOString();
    await ask(5, 8, 'guest', {
      checkIn: lagos(day(5)),
      checkOut: lagos(day(8)),
    }).expect(201);
    expect(bookings[0].checkIn.toISOString().slice(0, 10)).toBe(day(5));
    expect(bookings[0].nights).toBe(3);
  });

  it('blocks taken nights but lets the next guest arrive on checkout day', async () => {
    await ask(5, 8).expect(201);
    await ask(6, 9, 'second').expect(201); // only requests so far
    await post('/b1/accept', 'host').expect(201);
    await ask(7, 10, 'second').expect(409);
    await ask(8, 10, 'second').expect(201);
    await ask(3, 5, 'second').expect(201);
  });

  it('counts older bookings saved at Lagos midnight by their real days', async () => {
    await ask(5, 8);
    const early = (d: number) =>
      new Date(new Date(day(d)).getTime() - 60 * 60 * 1000);
    Object.assign(bookings[0], {
      status: 'CONFIRMED',
      checkIn: early(5),
      checkOut: early(8),
    });
    await ask(3, 5, 'second').expect(201);
    await ask(8, 9, 'second').expect(201);
    await ask(4, 6, 'second').expect(409);
    await ask(7, 9, 'second').expect(409);
    const { body } = await get('/taken/l1').expect(200);
    expect(body[0].checkIn.slice(0, 10)).toBe(day(5));
  });

  it('does not take the same request twice from one guest', async () => {
    await ask(5, 8).expect(201);
    await ask(5, 8).expect(409);
  });

  it('accepting tells the guest and turns down rivals', async () => {
    await ask(5, 8);
    await ask(6, 9, 'second');
    await ask(20, 22, 'second');
    notify.mockClear();
    const res = await post('/b1/accept', 'host').expect(201);
    expect(res.body.status).toBe('CONFIRMED');
    expect(bookings.map((b) => b.status)).toEqual([
      'CONFIRMED',
      'CANCELLED',
      'PENDING',
    ]);
    expect(prisma.$queryRaw).toHaveBeenCalled();
    expect(notify.mock.calls.map(([n]) => [n.userId, n.type])).toEqual([
      ['guest', 'STAY_CONFIRMED'],
      ['second', 'STAY_DECLINED'],
    ]);
  });

  it('will not accept over a confirmed stay, or answer twice', async () => {
    await ask(5, 8);
    await ask(6, 9, 'second');
    bookings[0].status = 'CONFIRMED';
    await post('/b2/accept', 'host').expect(409);
    await post('/b1/accept', 'host').expect(400);
    expect(bookings[1].status).toBe('PENDING');
  });

  it('will not accept a stay whose dates have passed', async () => {
    await ask(5, 8);
    bookings[0].checkIn = new Date(day(-4));
    bookings[0].checkOut = new Date(day(-2));
    await post('/b1/accept', 'host').expect(400);
  });

  it('declining frees the dates, even after accepting', async () => {
    await ask(5, 8);
    await post('/b1/accept', 'host').expect(201);
    const res = await post('/b1/decline', 'host').expect(201);
    expect(res.body.status).toBe('CANCELLED');
    await post('/b1/decline', 'host').expect(400);
    await ask(5, 8, 'second').expect(201);
  });

  it('only the host answers, and only the guest cancels', async () => {
    await ask(5, 8);
    for (const who of ['guest', 'other']) {
      await post('/b1/accept', who).expect(403);
      await post('/b1/decline', who).expect(403);
    }
    await post('/b1/accept').expect(401);
    await post('/b1/cancel', 'second').expect(403);
    await get('/b1', 'second').expect(403);
    await get('/b1', 'host').expect(200);
    notify.mockClear();
    await post('/b1/cancel', 'guest').expect(201);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'host', type: 'STAY_CANCELLED' }),
    );
    await post('/b1/cancel', 'guest').expect(400);
  });

  it('lists each side its own bookings', async () => {
    await ask(5, 8);
    expect((await get('/host', 'host').expect(200)).body.total).toBe(1);
    expect((await get('/host', 'other').expect(200)).body.total).toBe(0);
    expect((await get('', 'guest').expect(200)).body.total).toBe(1);
    await get('/host').expect(401);
  });

  it('shows taken nights to anyone, without the guest', async () => {
    await ask(5, 8);
    expect((await get('/taken/l1').expect(200)).body).toEqual([]);
    await post('/b1/accept', 'host');
    const { body } = await get('/taken/l1').expect(200);
    expect(body).toHaveLength(1);
    expect(Object.keys(body[0]).sort()).toEqual(['checkIn', 'checkOut']);
  });
});

describe('stay dates', () => {
  it('reads one day from either way of sending it', () => {
    const want = '2026-12-29T00:00:00.000Z';
    expect(stayDay(new Date('2026-12-29')).toISOString()).toBe(want);
    expect(stayDay(new Date('2026-12-28T23:00:00Z')).toISOString()).toBe(want);
  });
  it('writes a range plainly', () => {
    expect(stayLabel(new Date('2026-12-29'), new Date('2027-01-02'))).toBe(
      '29 Dec 2026 to 2 Jan 2027',
    );
  });
});
