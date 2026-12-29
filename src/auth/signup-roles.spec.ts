import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as request from 'supertest';
import { MailService } from '../mail/mail.service';
import { createHttpApp } from '../testing/http-app';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';

describe('POST /auth/signup roles', () => {
  let app: INestApplication;
  let created: any;
  const none = async () => ({});
  const prisma = {
    user: {
      findUnique: async () => created ?? null,
      create: async ({ data }: any) => (created = { id: 'u1', ...data }),
    },
    partialSignup: { updateMany: none },
    emailVerificationToken: { create: none },
    refreshToken: { create: none },
    session: { create: async () => ({ id: 's1' }) },
  };
  const base = {
    name: 'Ada Obi',
    email: 'ada@example.com',
    password: 'Passw0rdX',
  };
  const signup = (body: object) =>
    request(app.getHttpServer())
      .post('/auth/signup')
      .send({ ...base, ...body });

  beforeAll(async () => {
    app = await createHttpApp({
      controller: AuthController,
      prisma,
      providers: [
        AuthService,
        { provide: JwtService, useValue: new JwtService({}) },
        { provide: MailService, useValue: { sendEmail: none } },
      ],
    });
  });
  afterAll(() => app.close());
  beforeEach(() => (created = undefined));

  it.each(['ADMIN', 'admin', 'SUPERUSER', null, undefined])(
    'refuses role %p and creates nothing',
    async (role) => {
      expect((await signup({ role })).status).toBe(400);
      expect(created).toBeUndefined();
    },
  );

  it('refuses ADMIN in the service even if validation is bypassed', async () => {
    await expect(
      app.get(AuthService).signup({ ...base, role: 'ADMIN' }, {}),
    ).rejects.toThrow('You cannot sign up with that role');
    expect(created).toBeUndefined();
  });

  it.each([
    ['BUYER', {}],
    ['AGENT', { agent: { agencyName: 'A', businessAddress: 'Lagos' } }],
    [
      'VENDOR',
      {
        vendor: {
          serviceCategory: 'Tiles',
          yearsExperience: '3',
          serviceArea: 'Lagos',
        },
      },
    ],
  ])('still lets a %s sign up', async (role, profile) => {
    const res = await signup({ role, ...profile });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe(role);
  });

  it.each([{}, { agent: {} }])(
    'lets an agent sign up without agency details (%j)',
    async (extra) => {
      expect((await signup({ role: 'AGENT', ...extra })).status).toBe(201);
      expect(created.agentProfile.create).toMatchObject({
        agencyName: '',
        businessAddress: '',
        licenseNumber: null,
      });
    },
  );

  it('keeps the agency details older apps still send', async () => {
    const agent = { agencyName: ' Obi Homes ', businessAddress: 'Lekki' };
    await signup({ role: 'AGENT', agent });
    expect(created.agentProfile.create).toMatchObject({
      agencyName: 'Obi Homes',
      businessAddress: 'Lekki',
    });
  });

  it.each([{}, { vendor: {} }])(
    'lets a marketplace seller sign up without trade details (%j)',
    async (extra) => {
      expect((await signup({ role: 'VENDOR', ...extra })).status).toBe(201);
      expect(created.vendorProfile.create).toEqual({
        serviceCategory: '',
        yearsExperience: '',
        serviceArea: '',
      });
    },
  );

  it('keeps the details the website still sends for a seller', async () => {
    const vendor = {
      serviceCategory: ' Furniture & Interiors ',
      yearsExperience: '3',
      serviceArea: 'Lagos',
    };
    await signup({ role: 'VENDOR', vendor });
    expect(created.vendorProfile.create).toEqual({
      serviceCategory: 'Furniture & Interiors',
      yearsExperience: '3',
      serviceArea: 'Lagos',
    });
  });
});
