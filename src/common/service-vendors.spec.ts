import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { BookmarksService } from '../bookmarks/bookmarks.service';
import { FeedController } from '../feed/feed.controller';
import { FeedService } from '../feed/feed.service';
import { B2Service } from '../storage/b2.service';
import { bearer, createHttpApp, sessionUser } from '../testing/http-app';
import { VendorJobsService } from '../vendor-jobs/vendor-jobs.service';
import { VendorsController } from '../vendors/vendors.controller';
import { VendorsService } from '../vendors/vendors.service';

/** Just enough of Prisma's `where` to answer who is visible. */
const PEOPLE: Record<string, any> = {
  plumber: { ...sessionUser('plumber', 'VENDOR', 'p@x.ng'), stores: [] },
  closed: { ...sessionUser('closed', 'VENDOR', 'c@x.ng'), stores: [false] },
  seller: { ...sessionUser('seller', 'VENDOR', 's@x.ng'), stores: [true] },
  agent: { ...sessionUser('agent', 'AGENT', 'a@x.ng'), stores: [] },
  buyer: { ...sessionUser('buyer', 'BUYER', 'b@x.ng'), stores: [] },
};
const matches = (u: any, where: any): boolean =>
  Object.entries(where ?? {}).every(([key, want]: [string, any]) => {
    if (key === 'OR') return want.some((w: any) => matches(u, w));
    if (key === 'ownedStores') return u.stores.includes(want.some.active);
    if (want && typeof want === 'object') return u[key] !== want.not;
    return u[key] === want;
  });

describe('service vendors are hidden from everyone else', () => {
  describe('the vendor directory', () => {
    let app: INestApplication;
    const vendors = {
      list: jest.fn(),
      getPublicStats: jest.fn(),
      createReview: jest.fn(),
      getPublicProfile: jest.fn(async (id: string) => ({ id })),
      listPublicServices: jest.fn(async () => []),
      getPublicAvailability: jest.fn(async () => ({})),
      listReviews: jest.fn(async () => []),
      getMe: jest.fn(async (id: string) => ({ id })),
    };

    beforeAll(async () => {
      app = await createHttpApp({
        controller: VendorsController,
        providers: [
          { provide: VendorsService, useValue: vendors },
          { provide: B2Service, useValue: {} },
        ],
        prisma: {
          user: { findUnique: async ({ where }: any) => PEOPLE[where.id] },
        },
      });
    });
    afterAll(() => app.close());

    it('lists nobody', async () => {
      const list = await request(app.getHttpServer()).get('/vendors?limit=50');
      expect(list.status).toBe(200);
      expect(list.body).toMatchObject({ items: [], total: 0, limit: 50 });
      const stats = await request(app.getHttpServer()).get('/vendors/stats');
      expect(stats.body.total).toBe(0);
      expect(vendors.list).not.toHaveBeenCalled();
    });

    it.each(['', '/services', '/availability', '/reviews'])(
      'closes a vendor page%s to guests, buyers and agents, not the vendor',
      async (path) => {
        const url = `/vendors/plumber${path}`;
        const as = (id: string) =>
          request(app.getHttpServer()).get(url).set('Authorization', bearer(id));
        const [guest, buyer, agent, self] = await Promise.all([
          request(app.getHttpServer()).get(url),
          as('buyer'),
          as('agent'),
          as('plumber'),
        ]);
        expect([guest, buyer, agent, self].map((r) => r.status)).toEqual([
          404, 404, 404, 200,
        ]);
      },
    );

    it('still opens the vendor’s own account', async () => {
      const me = await request(app.getHttpServer())
        .get('/vendors/me')
        .set('Authorization', bearer('plumber'));
      expect(me.body).toEqual({ id: 'plumber' });
    });
  });

  it('refuses new bookings and saves', async () => {
    const jobs = new VendorJobsService({} as any, {} as any, {} as any);
    await expect(
      jobs.createBooking({ vendorId: 'plumber' } as any, 'buyer'),
    ).rejects.toThrow('not available right now');

    const saved = new BookmarksService({
      bookmark: { findFirst: async () => null },
    } as any);
    await expect(
      saved.toggle('buyer', { entityId: 'plumber', type: 'SERVICE' }),
    ).rejects.toThrow('Vendor not found');
    await expect(saved.listByType('buyer', 'SERVICE')).resolves.toEqual([]);
  });

  describe('the community feed', () => {
    let app: INestApplication;
    const posts = Object.values(PEOPLE).map((author) => ({
      id: `post-${author.id}`,
      body: '',
      author: {
        ...author,
        vendorProfile: { verified: true, serviceCategory: 'Plumbing' },
      },
      pollOptions: [],
      _count: { likes: 0, comments: 0 },
    }));
    const shown = (where: any) =>
      posts.filter((p) =>
        [where.author, ...(where.AND ?? []).map((a: any) => a.author)].every(
          (w) => matches(p.author, w),
        ),
      );
    const prisma = {
      $transaction: (all: Promise<unknown>[]) => Promise.all(all),
      user: {
        findUnique: async ({ where }: any) => PEOPLE[where.id],
        findFirst: async ({ where }: any) => {
          const user = posts.find((p) => p.author.id === where.id)?.author;
          return user && matches(user, where)
            ? { ...user, _count: { feedPosts: 0, followers: 0, following: 0 } }
            : null;
        },
      },
      userFollow: { findUnique: async () => null, findMany: async () => [] },
      feedLike: { findMany: async () => [] },
      feedSave: { findMany: async () => [] },
      feedPollVote: { findMany: async () => [] },
      feedPost: {
        count: async ({ where }: any) => shown(where).length,
        findMany: async ({ where }: any) => shown(where),
        findFirst: async ({ where }: any) =>
          shown({ author: where.author }).find((p) => p.id === where.id) ?? null,
      },
      feedComment: {
        findMany: async ({ where }: any) =>
          shown({ author: where.author }).map((p) => ({
            id: p.author.id,
            author: p.author,
            replies: [],
          })),
      },
    };
    const get = (path: string, as?: string) => {
      const call = request(app.getHttpServer()).get(path);
      return as ? call.set('Authorization', bearer(as)) : call;
    };

    beforeAll(async () => {
      app = await createHttpApp({
        controller: FeedController,
        providers: [FeedService],
        prisma,
      });
    });
    afterAll(() => app.close());

    it('drops their posts but keeps marketplace sellers', async () => {
      const ids = (r: any) => r.body.items.map((p: any) => p.author.id);
      const buyer = await get('/feed', 'buyer');
      expect(ids(buyer)).toEqual(['seller', 'agent', 'buyer']);
      expect(buyer.body.total).toBe(3);
      expect(buyer.body.items[0].author.serviceCategory).toBeNull();
      // A vendor still sees what they posted themselves.
      expect(ids(await get('/feed', 'plumber'))).toContain('plumber');
    });

    it('drops their comments and closes comments on their posts', async () => {
      const comments = await get('/feed/post-agent/comments', 'buyer');
      expect(comments.body.map((c: any) => c.id)).toEqual([
        'seller',
        'agent',
        'buyer',
      ]);
      expect((await get('/feed/post-plumber/comments', 'buyer')).status).toBe(
        404,
      );
    });

    it('hides their profile, but not a seller’s', async () => {
      const status = async (id: string, as?: string) =>
        (await get(`/feed/users/${id}`, as)).status;
      expect(await status('plumber', 'agent')).toBe(404);
      expect(await status('closed')).toBe(404);
      expect(await status('seller', 'agent')).toBe(200);
      expect(await status('plumber', 'plumber')).toBe(200);
    });
  });
});
