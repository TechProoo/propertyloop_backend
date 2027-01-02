import {
  INestApplication,
  Provider,
  Type,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
import { PrismaService } from '../prisma/prisma.service';

const SECRET = 'test-secret';

/**
 * One controller behind the real JWT strategy, guards and validation pipe,
 * with only the database faked. For specs about who may call a route.
 */
export async function createHttpApp(options: {
  controller: Type<unknown>;
  providers: Provider[];
  prisma: object;
}): Promise<INestApplication> {
  const module = await Test.createTestingModule({
    imports: [PassportModule],
    controllers: [options.controller],
    providers: [
      ...options.providers,
      JwtStrategy,
      { provide: PrismaService, useValue: options.prisma },
      {
        provide: ConfigService,
        useValue: {
          get: (key: string) =>
            key === 'JWT_ACCESS_SECRET' ? SECRET : undefined,
        },
      },
    ],
  }).compile();

  const app = module.createNestApplication();
  // Same options as main.ts.
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  await app.init();
  return app;
}

export function bearer(userId: string, expiresIn = 900): string {
  const token = new JwtService({}).sign(
    { sub: userId },
    {
      secret: SECRET,
      issuer: 'propertyloop',
      audience: 'propertyloop-client',
      expiresIn,
    },
  );
  return `Bearer ${token}`;
}

export function sessionUser(id: string, role: string, email: string) {
  return {
    id,
    role,
    email,
    name: id,
    isActive: true,
    deletedAt: null,
    agentProfile: null,
    // Buyers and sellers need a paid month; tests about that set their own.
    membership: { paidUntil: new Date(Date.now() + 86_400_000) },
    staffProfile: null,
  };
}
