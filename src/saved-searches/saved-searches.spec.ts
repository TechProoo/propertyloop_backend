import {
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { SavedSearchesController } from './saved-searches.controller';
import { SavedSearchesService } from './saved-searches.service';

describe('account-owned saved searches', () => {
  let app: INestApplication;
  let sequence = 0;
  const rows = new Map<string, any>();
  const prisma = {
    savedSearch: {
      findMany: jest.fn(async ({ where }) =>
        [...rows.values()].filter((row) => row.userId === where.userId),
      ),
      upsert: jest.fn(async ({ create }) => {
        const existing = [...rows.values()].find(
          (row) =>
            row.userId === create.userId &&
            row.fingerprint === create.fingerprint,
        );
        if (existing) return existing;
        const row = {
          ...create,
          id: `saved-${++sequence}`,
          createdAt: new Date(),
        };
        rows.set(row.id, row);
        return row;
      }),
      deleteMany: jest.fn(async ({ where }) => {
        const row = rows.get(where.id);
        if (!row || row.userId !== where.userId) return { count: 0 };
        rows.delete(where.id);
        return { count: 1 };
      }),
    },
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [SavedSearchesController],
      providers: [
        SavedSearchesService,
        { provide: PrismaService, useValue: prisma },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate(context) {
          const req = context.switchToHttp().getRequest();
          const id = req.headers['x-test-user'];
          if (!id) throw new UnauthorizedException();
          req.user = { id };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
  });
  beforeEach(() => {
    rows.clear();
    jest.clearAllMocks();
  });
  afterAll(async () => {
    await app.close();
  });

  const criteria = {
    location: 'Lekki',
    type: 'RENT',
    minPrice: 1000000,
    maxPrice: 3000000,
    minBeds: 2,
  };

  it('requires authentication to list, save, and remove searches', async () => {
    await request(app.getHttpServer()).get('/saved-searches').expect(401);
    await request(app.getHttpServer())
      .post('/saved-searches')
      .send(criteria)
      .expect(401);
    await request(app.getHttpServer())
      .delete('/saved-searches/other')
      .expect(401);
  });

  it('persists and returns the same location, budget, bedrooms, and preference as JSON numbers', async () => {
    const created = await request(app.getHttpServer())
      .post('/saved-searches')
      .set('x-test-user', 'alice')
      .send(criteria)
      .expect(201);
    expect(created.body).toMatchObject(criteria);
    expect(created.body.fingerprint).toBeUndefined();
    const list = await request(app.getHttpServer())
      .get('/saved-searches')
      .set('x-test-user', 'alice')
      .expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].id).toBe(created.body.id);
  });

  it('makes repeated saves idempotent after case and whitespace normalization', async () => {
    const first = await request(app.getHttpServer())
      .post('/saved-searches')
      .set('x-test-user', 'alice')
      .send(criteria)
      .expect(201);
    const second = await request(app.getHttpServer())
      .post('/saved-searches')
      .set('x-test-user', 'alice')
      .send({ ...criteria, location: '  LEKKI  ' })
      .expect(201);
    expect(second.body.id).toBe(first.body.id);
    expect(rows.size).toBe(1);
  });

  it('never lists or deletes another account’s search', async () => {
    const first = await request(app.getHttpServer())
      .post('/saved-searches')
      .set('x-test-user', 'alice')
      .send(criteria)
      .expect(201);
    const other = await request(app.getHttpServer())
      .get('/saved-searches')
      .set('x-test-user', 'bob')
      .expect(200);
    expect(other.body).toEqual([]);
    await request(app.getHttpServer())
      .delete(`/saved-searches/${first.body.id}`)
      .set('x-test-user', 'bob')
      .expect(404);
    expect(rows.size).toBe(1);
    await request(app.getHttpServer())
      .delete(`/saved-searches/${first.body.id}`)
      .set('x-test-user', 'alice')
      .expect(200);
    expect(rows.size).toBe(0);
  });

  it.each([
    {},
    { location: '  ' },
    { type: 'LEASE' },
    { ...criteria, minPrice: -1 },
    { ...criteria, minPrice: 4000000 },
    { ...criteria, minBeds: 1.5 },
    { ...criteria, maxPrice: Number.MAX_SAFE_INTEGER + 1 },
    { ...criteria, userId: 'bob' },
  ])(
    'rejects invalid filters and attempts to choose another owner: %j',
    async (payload) => {
      await request(app.getHttpServer())
        .post('/saved-searches')
        .set('x-test-user', 'alice')
        .send(payload)
        .expect(400);
      expect(prisma.savedSearch.upsert).not.toHaveBeenCalled();
    },
  );
});
