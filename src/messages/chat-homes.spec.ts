import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import type { App } from 'supertest/types';
import { bearer, createHttpApp, sessionUser } from '../testing/http-app';
import { ChatGateway } from './chat.gateway';
import { MessagesController } from './messages.controller';
import { MessagesService } from './messages.service';

type Row = Record<string, any>;

const users: Record<string, Row> = {
  buyer: sessionUser('buyer', 'BUYER', 'buyer@example.com'),
  agent: sessionUser('agent', 'AGENT', 'agent@example.com'),
};
const homes: Row[] = [
  { id: 'loft', title: 'Lekki loft', coverImage: 'loft.jpg', status: 'ACTIVE' },
  { id: 'villa', title: 'Ajah villa', coverImage: 'villa.jpg', status: 'SOLD' },
  {
    id: 'draft',
    title: 'Not out',
    coverImage: 'd.jpg',
    status: 'PENDING_REVIEW',
  },
];
let chat: Row;

const prisma: Row = {
  user: {
    findUnique: ({ where }: Row) => Promise.resolve(users[where.id] ?? null),
  },
  blockedUser: {
    findMany: () => Promise.resolve([]),
    findFirst: () => Promise.resolve(null),
  },
  conversationParticipant: {
    findMany: () => Promise.resolve([{ conversationId: 'c1', unreadCount: 0 }]),
    findFirst: () =>
      Promise.resolve({ conversationId: 'c1', conversation: chat }),
  },
  conversation: {
    findMany: () => Promise.resolve([chat]),
    count: () => Promise.resolve(1),
    update: jest.fn(({ data }: Row) =>
      Promise.resolve(Object.assign(chat, data)),
    ),
  },
  listing: {
    findMany: jest.fn(({ where, select }: Row) =>
      Promise.resolve(
        homes
          .filter(
            (h) =>
              where.id.in.includes(h.id) && where.status.in.includes(h.status),
          )
          .map((h) =>
            Object.fromEntries(Object.keys(select).map((k) => [k, h[k]])),
          ),
      ),
    ),
  },
};

describe('The home a chat is about', () => {
  let app: INestApplication<App>;
  const list = async () =>
    (
      await request(app.getHttpServer())
        .get('/messages/conversations')
        .set('Authorization', bearer('buyer'))
        .expect(200)
    ).body.items[0];
  const open = (listingId?: string) =>
    request(app.getHttpServer())
      .post('/messages/conversations')
      .set('Authorization', bearer('buyer'))
      .send({
        recipientId: 'agent',
        recipientRole: 'AGENT',
        senderRole: 'BUYER',
        listingId,
      });

  beforeAll(async () => {
    app = await createHttpApp({
      controller: MessagesController,
      prisma,
      providers: [MessagesService, { provide: ChatGateway, useValue: {} }],
    });
  });
  afterAll(() => app.close());
  beforeEach(() => {
    jest.clearAllMocks();
    chat = {
      id: 'c1',
      listingId: 'loft',
      productId: null,
      isInternal: false,
      updatedAt: new Date(),
      participants: ['buyer', 'agent'].map((id) => ({
        userId: id,
        role: users[id].role,
        user: users[id],
      })),
      messages: [{ text: 'Hi', senderUserId: 'agent', createdAt: new Date() }],
    };
  });

  it('comes with its title and photo', async () => {
    expect((await list()).listing).toEqual({
      id: 'loft',
      title: 'Lekki loft',
      coverImage: 'loft.jpg',
    });
  });

  it('stays once the home is sold, but an unpublished one is not shown', async () => {
    chat.listingId = 'villa';
    expect((await list()).listing.title).toBe('Ajah villa');
    chat.listingId = 'draft';
    expect((await list()).listing).toBeNull();
  });

  it('is empty for a chat about nothing in particular', async () => {
    chat.listingId = null;
    expect((await list()).listing).toBeNull();
    expect(prisma.listing.findMany).not.toHaveBeenCalled();
  });

  it('follows the home the chat was last opened from', async () => {
    const res = await open('villa');
    expect(res.body).toEqual({ conversationId: 'c1', created: false });
    expect((await list()).listing.id).toBe('villa');
  });

  it('is left alone when opened from elsewhere, or for a staff thread', async () => {
    await open();
    await open('loft');
    chat.isInternal = true;
    await open('villa');
    expect(prisma.conversation.update).not.toHaveBeenCalled();
  });
});
