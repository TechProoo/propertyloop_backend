import { Controller, Get, INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import request = require('supertest');
import { B2Service } from '../storage/b2.service';
import { MediaUrlService } from './media-url.service';
import { MediaController } from './media.controller';
import { WatermarkService } from './watermark.service';

@Controller('other')
class OtherController {
  @Get()
  get() {
    return 'ok';
  }
}

describe('photo rate limit', () => {
  let app: INestApplication;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      // The same per-IP default as app.module.ts.
      imports: [
        ThrottlerModule.forRoot({
          throttlers: [{ name: 'default', ttl: 60000, limit: 30 }],
        }),
      ],
      controllers: [MediaController, OtherController],
      providers: [
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        {
          provide: B2Service,
          useValue: {
            getPublicBaseUrl: () => 'https://files.test',
            getObjectBuffer: async () => ({ buffer: Buffer.from('photo') }),
          },
        },
        { provide: MediaUrlService, useValue: { isAllowedKey: () => true } },
        {
          provide: WatermarkService,
          useValue: {
            apply: async (buffer: Buffer) => ({
              buffer,
              contentType: 'image/jpeg',
            }),
          },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.listen(0);
  });

  afterEach(() => app.close());

  async function statuses(path: string, count: number) {
    const seen: number[] = [];
    for (let i = 0; i < count; i++) {
      seen.push((await request(app.getHttpServer()).get(path)).status);
    }
    return seen;
  }

  it('serves 300 photos a minute to one address, then refuses', async () => {
    const seen = await statuses('/media/img?key=listings/a.jpg&w=640', 301);
    expect(seen.slice(0, 300).every((status) => status === 200)).toBe(true);
    expect(seen[300]).toBe(429);
  });

  it('leaves other routes on the default limit', async () => {
    await statuses('/media/img?key=listings/a.jpg', 40);
    const seen = await statuses('/other', 31);
    expect(seen[29]).toBe(200);
    expect(seen[30]).toBe(429);
  });
});
