import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { CurrentUserData } from '../auth/decorators/current-user.decorator';
import { CreateReviewDto } from './dto/review.dto';

/** Ratings, which only someone whose order was delivered can leave. */
@Injectable()
export class MarketplaceReviewsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Identified by order number, like disputes: a signed-in buyer must own the
   * order, and a guest order can be rated by whoever holds its number.
   */
  async create(orderNumber: string, dto: CreateReviewDto, user?: CurrentUserData) {
    const order = await this.prisma.marketplaceOrder.findUnique({
      where: { orderNumber },
      include: { items: { where: { productId: dto.productId } } },
    });
    const item = order?.items[0];
    if (!order || !item || (order.buyerUserId && order.buyerUserId !== user?.id)) {
      throw new NotFoundException('Order not found');
    }
    if (user?.id === item.vendorUserId) {
      throw new BadRequestException('You cannot rate your own store.');
    }
    if (!item.deliveredAt) {
      throw new BadRequestException('You can rate this once it is delivered.');
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.marketplaceReview.create({
          data: {
            orderItemId: item.id,
            productId: item.productId,
            storeId: item.storeId,
            authorName: shortName(order.buyerName),
            rating: dto.rating,
            comment: dto.comment?.trim() ?? '',
          },
        });
        const average = async (where: { productId?: string; storeId?: string }) => {
          const r = await tx.marketplaceReview.aggregate({
            where,
            _avg: { rating: true },
            _count: true,
          });
          return { rating: r._avg.rating ?? 0, reviewsCount: r._count };
        };
        await tx.marketplaceProduct.update({
          where: { id: item.productId },
          data: await average({ productId: item.productId }),
        });
        await tx.marketplaceStore.update({
          where: { id: item.storeId },
          data: await average({ storeId: item.storeId }),
        });
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw new ConflictException('You have already rated this.');
      }
      throw err;
    }
    return { rating: dto.rating };
  }
}

/** "Bola Adeyemi" → "Bola A." — reviews are public. */
function shortName(full: string): string {
  const [first, ...rest] = full.trim().split(/\s+/);
  const last = rest.pop();
  return last ? `${first} ${last[0].toUpperCase()}.` : first;
}
