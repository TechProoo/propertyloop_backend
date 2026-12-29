import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PaystackService } from '../payments/paystack.service';
import { PaymentsService } from '../payments/payments.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '../notifications/notification-types';
import { MailService } from '../mail/mail.service';
import { sendPlainEmail } from '../mail/plain-email';
import {
  CreateMarketplaceOrderDto,
  CreateMarketplaceOrderItemDto,
  QuoteMarketplaceOrderDto,
} from './dto/create-order.dto';
import {
  commissionFor,
  deliveryFeeFor,
  paystackFeeFor,
  percentOffFor,
  platformFeeFor,
  resolveCommissionPct,
} from './marketplace.constants';
import type { CurrentUserData } from '../auth/decorators/current-user.decorator';

@Injectable()
export class MarketplaceOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly paystack: PaystackService,
    private readonly payments: PaymentsService,
    private readonly config: ConfigService,
    private readonly notifications: NotificationsService,
    private readonly mail: MailService,
  ) {}

  /** What a cart costs right now, store by store. Orders use the same sums. */
  async quote(dto: QuoteMarketplaceOrderDto) {
    const cart = await this.priceCart(dto.items, dto.discountCode);
    return {
      subtotal: cart.subtotal,
      discountNaira: cart.discountNaira,
      deliveryFee: cart.deliveryFee,
      platformFee: cart.platformFee,
      total: cart.total,
      stores: cart.stores,
    };
  }

  /**
   * Price a cart from the database: each line's discount and commission, each
   * store's own delivery fee, and what every vendor is due.
   */
  private async priceCart(
    items: CreateMarketplaceOrderItemDto[],
    discountCode?: string,
  ) {
    // One product per id — collapse duplicate lines the client may have sent.
    const quantities = new Map<string, number>();
    const optionsById = new Map<string, Record<string, string> | undefined>();
    for (const item of items) {
      quantities.set(
        item.productId,
        (quantities.get(item.productId) ?? 0) + item.quantity,
      );
      if (item.options) optionsById.set(item.productId, item.options);
    }

    const productIds = [...quantities.keys()];
    const products = await this.prisma.marketplaceProduct.findMany({
      where: { id: { in: productIds }, active: true },
      include: { store: true },
    });
    if (products.length !== productIds.length) {
      throw new BadRequestException(
        'One or more items are no longer available.',
      );
    }
    for (const p of products) {
      if (!p.inStock || !p.store.active || p.stockQty === 0) {
        throw new BadRequestException(`"${p.name}" is out of stock.`);
      }
      if (p.stockQty !== null && quantities.get(p.id)! > p.stockQty) {
        throw new BadRequestException(
          `Only ${p.stockQty} of "${p.name}" left. Please lower the quantity.`,
        );
      }
    }

    // Each vendor's Paystack subaccount, if they have set one up. When present,
    // their share is split to them at checkout (immediate payout); when absent,
    // the share stays with PropertyLoop and is recorded as owed for manual
    // settlement. Looked up once, keyed by the store owner.
    const vendorIds = [...new Set(products.map((p) => p.store.ownerUserId))];
    const bankAccounts = await this.prisma.vendorBankAccount.findMany({
      where: { vendorUserId: { in: vendorIds } },
      select: { vendorUserId: true, paystackSubaccountCode: true },
    });
    const subaccountByVendor = new Map(
      bankAccounts.map((b) => [b.vendorUserId, b.paystackSubaccountCode]),
    );

    const lines = products.map((p) => {
      const quantity = quantities.get(p.id)!;
      const lineTotal = p.priceNaira * quantity;
      // The store's own code, so the vendor bears it, and commission is taken
      // on what the buyer really pays.
      const discountNaira = Math.round(
        (lineTotal * percentOffFor(p.store.promo, discountCode)) / 100,
      );
      const commissionPct = resolveCommissionPct(
        p.store.category,
        p.store.commissionPctOverride,
      );
      const commissionNaira = commissionFor(
        lineTotal - discountNaira,
        commissionPct,
      );
      return {
        productId: p.id,
        storeId: p.storeId,
        name: p.name,
        image: p.coverImage,
        storeName: p.store.name,
        category: p.category,
        vendorUserId: p.store.ownerUserId,
        unitPrice: p.priceNaira,
        quantity,
        options: optionsById.get(p.id) ?? undefined,
        discountNaira,
        commissionPct,
        commissionNaira,
        // The store's delivery fee is added to its first line below.
        deliveryShareNaira: 0,
        vendorNetNaira: lineTotal - discountNaira - commissionNaira,
        // Which subaccount this line's share will settle to, if any. payoutStatus
        // is resolved from this when the order is confirmed paid.
        paystackSubaccount:
          subaccountByVendor.get(p.store.ownerUserId) ?? (null as string | null),
      };
    });

    // Each store delivers its own items, so it charges its own fee and keeps
    // all of it, free of commission.
    const storesById = new Map(products.map((p) => [p.storeId, p.store]));
    const stores = [...storesById].map(([storeId, store]) => {
      const own = lines.filter((l) => l.storeId === storeId);
      const subtotal = own.reduce((s, l) => s + l.unitPrice * l.quantity, 0);
      const deliveryFee = deliveryFeeFor(store, subtotal);
      own[0].deliveryShareNaira = deliveryFee;
      own[0].vendorNetNaira += deliveryFee;
      return {
        storeSlug: store.slug,
        storeName: store.name,
        subtotal,
        discountNaira: own.reduce((s, l) => s + l.discountNaira, 0),
        deliveryFee,
        freeDeliveryFrom: store.freeDeliveryFrom,
      };
    });

    const subtotal = stores.reduce((s, x) => s + x.subtotal, 0);
    const discountNaira = stores.reduce((s, x) => s + x.discountNaira, 0);
    const deliveryFee = stores.reduce((s, x) => s + x.deliveryFee, 0);
    const platformFee = platformFeeFor(subtotal - discountNaira);
    return {
      lines,
      stores,
      subtotal,
      discountNaira,
      deliveryFee,
      platformFee,
      total: subtotal - discountNaira + deliveryFee + platformFee,
    };
  }

  /**
   * Create a PENDING order from server-trusted prices and open a Paystack
   * checkout for it. The client never dictates the amount — every price, fee
   * and commission is recomputed here from the database, so a tampered cart
   * can't change what is charged or what a vendor is owed.
   */
  async createAndInitialize(
    dto: CreateMarketplaceOrderDto,
    user?: CurrentUserData,
  ) {
    if (!dto.items.length) {
      throw new BadRequestException('Your cart is empty.');
    }

    const cart = await this.priceCart(dto.items, dto.discountCode);
    const { subtotal, discountNaira, deliveryFee, platformFee, total } = cart;
    if (dto.discountCode?.trim() && !discountNaira) {
      throw new BadRequestException(
        'That code does not work for anything in your cart.',
      );
    }
    if (dto.expectedTotal !== undefined && dto.expectedTotal !== total) {
      throw new BadRequestException(
        `The total is now ₦${total.toLocaleString('en-NG')}. Please check your order and try again.`,
      );
    }

    const agentByProduct = await this.agentsBehind(dto, user?.id);
    const itemsData = cart.lines.map((l) => ({
      ...l,
      referredByUserId: agentByProduct.get(l.productId) ?? null,
    }));

    // On a very small order our cut can be less than Paystack's fee. Don't
    // split those: the vendor's full share is recorded as owed instead.
    const autoPaid = itemsData
      .filter((it) => it.paystackSubaccount)
      .reduce((sum, it) => sum + it.vendorNetNaira, 0);
    if (total - autoPaid < paystackFeeFor(total)) {
      for (const it of itemsData) it.paystackSubaccount = null;
    }

    // Dynamic split: aggregate each subaccount's net share (kobo). Vendors
    // without a subaccount are simply absent from the split, so their share
    // stays in PropertyLoop's account and is settled manually. PropertyLoop
    // (the main account) keeps the commission and platform fee and bears the
    // Paystack transaction fee.
    const shareBySubaccount = new Map<string, number>();
    for (const it of itemsData) {
      if (!it.paystackSubaccount) continue;
      shareBySubaccount.set(
        it.paystackSubaccount,
        (shareBySubaccount.get(it.paystackSubaccount) ?? 0) + it.vendorNetNaira,
      );
    }
    const split =
      shareBySubaccount.size > 0
        ? {
            type: 'flat' as const,
            currency: 'NGN' as const,
            bearer_type: 'account' as const,
            subaccounts: [...shareBySubaccount.entries()].map(
              ([subaccount, naira]) => ({ subaccount, share: naira * 100 }),
            ),
          }
        : undefined;

    const orderNumber = this.makeOrderNumber();
    // Reference and order number share a value: it is unique, traceable in the
    // Paystack dashboard, and lets the webhook find the order directly.
    const reference = orderNumber;

    const order = await this.prisma.marketplaceOrder.create({
      data: {
        orderNumber,
        paystackRef: reference,
        buyerUserId: user?.id ?? null,
        buyerName: dto.buyerName.trim(),
        buyerEmail: dto.buyerEmail.trim().toLowerCase(),
        buyerPhone: dto.buyerPhone.trim(),
        address: dto.address.trim(),
        city: dto.city.trim(),
        state: dto.state.trim(),
        notes: dto.notes?.trim() || null,
        subtotal,
        discountNaira,
        discountCode: discountNaira
          ? dto.discountCode!.trim().toUpperCase()
          : null,
        deliveryFee,
        platformFee,
        total,
        status: 'PENDING',
        items: { create: itemsData },
      },
      include: { items: true },
    });

    const frontendUrl =
      this.config.get<string>('FRONTEND_URL') || 'http://localhost:5173';
    const callbackUrl =
      dto.returnUrl && dto.returnUrl.trim()
        ? this.paystack.buildMobileReturnUrl(dto.returnUrl.trim())
        : `${frontendUrl}/marketplace/order/${orderNumber}`;

    try {
      const { authorization_url } = await this.paystack.initializeTransaction({
        email: order.buyerEmail,
        amount: total * 100, // kobo
        reference,
        callback_url: callbackUrl,
        metadata: {
          type: 'marketplace_order',
          orderId: order.id,
          orderNumber,
        },
        ...(split && { split }),
      });

      return {
        orderNumber,
        reference,
        paymentUrl: authorization_url,
        total,
      };
    } catch {
      // Initialization failed — drop the dangling PENDING order so a retry
      // starts clean rather than leaving an unpayable shell behind.
      await this.prisma.marketplaceOrder
        .delete({ where: { id: order.id } })
        .catch(() => undefined);
      throw new BadRequestException(
        'We could not start the payment. Please try again.',
      );
    }
  }

  /**
   * Called on the buyer's return from Paystack. Verifies the charge (idempotent
   * with the webhook) and returns the order so the confirmation page can render
   * without waiting on the webhook.
   */
  async verifyAndGet(reference: string, user?: CurrentUserData) {
    await this.payments.handleMarketplaceChargeSuccess(reference);
    const order = await this.prisma.marketplaceOrder.findUnique({
      where: { paystackRef: reference },
      include: { items: { include: { review: true } } },
    });
    if (!order) throw new NotFoundException('Order not found');
    // Guests can read their own order by reference (it is unguessable); signed-in
    // buyers never see someone else's.
    if (order.buyerUserId && user && order.buyerUserId !== user.id) {
      throw new NotFoundException('Order not found');
    }
    return this.serialize(order);
  }

  async listForBuyer(userId: string, page = 1, limit = 24) {
    const skip = (page - 1) * limit;
    const [orders, total] = await Promise.all([
      this.prisma.marketplaceOrder.findMany({
        where: { buyerUserId: userId },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
        include: { items: { include: { review: true } } },
      }),
      this.prisma.marketplaceOrder.count({ where: { buyerUserId: userId } }),
    ]);
    return {
      items: orders.map((o) => this.serialize(o)),
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
    };
  }

  // ─── Vendor views ─────────────────────────────────────────────────────────

  /**
   * Paid orders that contain at least one of this vendor's items. Disputed and
   * refunded ones stay in view, so nobody ships an order that was called off.
   */
  async listForVendor(vendorUserId: string, page = 1, limit = 24) {
    const skip = (page - 1) * limit;
    const where: Prisma.MarketplaceOrderWhereInput = {
      status: { in: ['PAID', 'FULFILLED', 'DISPUTED', 'REFUNDED'] },
      items: { some: { vendorUserId } },
    };
    const [orders, total] = await Promise.all([
      this.prisma.marketplaceOrder.findMany({
        where,
        orderBy: { paidAt: 'desc' },
        skip,
        take: limit,
        // Only this vendor's lines — one buyer order can span several stores.
        include: {
          items: {
            where: { vendorUserId },
            include: { referredBy: { select: { name: true } } },
          },
        },
      }),
      this.prisma.marketplaceOrder.count({ where }),
    ]);
    return {
      items: orders.map((o) => ({
        ...this.serialize(o),
        // This vendor's own money and delivery, not the whole order's.
        yourShareNaira: o.items.reduce((s, i) => s + i.vendorNetNaira, 0),
        yourDeliveryNaira: o.items.reduce((s, i) => s + i.deliveryShareNaira, 0),
        delivered: o.items.every((i) => i.deliveredAt),
      })),
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
    };
  }

  /**
   * The vendor says their part of an order has reached the buyer. The order is
   * FULFILLED once every store in it has. The buyer is told, so a wrong claim
   * can be reported, and can now rate what they bought.
   */
  async markDelivered(vendorUserId: string, orderId: string) {
    const order = await this.prisma.marketplaceOrder.findFirst({
      where: { id: orderId, items: { some: { vendorUserId } } },
      include: { items: { where: { vendorUserId } } },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (order.status === 'DISPUTED') {
      throw new BadRequestException(
        'The buyer reported a problem with this order. Our team is reviewing it.',
      );
    }
    if (order.status !== 'PAID' && order.status !== 'FULFILLED') {
      throw new BadRequestException('Only a paid order can be delivered.');
    }

    const marked = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.marketplaceOrderItem.updateMany({
        where: { orderId, vendorUserId, deliveredAt: null },
        data: { deliveredAt: new Date() },
      });
      if (!count) return false; // already marked
      await tx.marketplaceStore.updateMany({
        where: { id: { in: [...new Set(order.items.map((i) => i.storeId))] } },
        data: { ordersFulfilled: { increment: 1 } },
      });
      const waiting = await tx.marketplaceOrderItem.count({
        where: { orderId, deliveredAt: null },
      });
      if (!waiting) {
        await tx.marketplaceOrder.updateMany({
          where: { id: orderId, status: 'PAID' },
          data: { status: 'FULFILLED' },
        });
      }
      return true;
    });

    if (marked) {
      const store = order.items[0].storeName;
      if (order.buyerUserId) {
        void this.notifications.notify({
          userId: order.buyerUserId,
          type: NotificationType.MARKETPLACE_ORDER_DELIVERED,
          title: 'Order delivered',
          body: `${store} marked order ${order.orderNumber} as delivered. Rate it, or report a problem if it has not reached you.`,
          data: { orderId, orderNumber: order.orderNumber },
        });
      }
      const site =
        this.config.get<string>('FRONTEND_URL') || 'https://propertyloop.ng';
      sendPlainEmail(
        this.mail,
        order.buyerEmail,
        `Your order from ${store} was delivered`,
        [
          `Hi ${order.buyerName.split(' ')[0]},`,
          `${store} marked your order ${order.orderNumber} as delivered.`,
          `You can rate what you bought, or report a problem if it has not reached you, on your order page: ${site}/marketplace/order/${order.orderNumber}`,
        ],
      );
    }
    return { delivered: true };
  }

  /** What the vendor has earned across paid marketplace orders. */
  async earningsForVendor(vendorUserId: string) {
    const rows = await this.prisma.marketplaceOrderItem.findMany({
      where: {
        vendorUserId,
        order: { status: { in: ['PAID', 'FULFILLED'] } },
      },
      select: {
        orderId: true,
        vendorNetNaira: true,
        commissionNaira: true,
        deliveryShareNaira: true,
        discountNaira: true,
        quantity: true,
        unitPrice: true,
      },
    });
    // What buyers paid for the goods, after any discount code.
    const gross = rows.reduce(
      (s, r) => s + r.unitPrice * r.quantity - r.discountNaira,
      0,
    );
    const commission = rows.reduce((s, r) => s + r.commissionNaira, 0);
    const delivery = rows.reduce((s, r) => s + r.deliveryShareNaira, 0);
    const net = rows.reduce((s, r) => s + r.vendorNetNaira, 0);
    return {
      orders: new Set(rows.map((r) => r.orderId)).size,
      lineItems: rows.length,
      grossNaira: gross,
      commissionNaira: commission,
      deliveryNaira: delivery,
      netNaira: net,
    };
  }

  // ─── Agent referrals ──────────────────────────────────────────────────────

  /** Paid sales that came through this agent's store links, one row per store. */
  async referredByAgent(agentUserId: string) {
    const rows = await this.prisma.marketplaceOrderItem.findMany({
      where: {
        referredByUserId: agentUserId,
        order: { status: { in: ['PAID', 'FULFILLED'] } },
      },
      select: {
        orderId: true,
        quantity: true,
        unitPrice: true,
        discountNaira: true,
        store: { select: { slug: true, name: true } },
      },
    });
    const byStore = new Map<
      string,
      { name: string; orders: Set<string>; salesNaira: number }
    >();
    for (const r of rows) {
      const s = byStore.get(r.store.slug) ?? {
        name: r.store.name,
        orders: new Set<string>(),
        salesNaira: 0,
      };
      s.orders.add(r.orderId);
      s.salesNaira += r.unitPrice * r.quantity - r.discountNaira;
      byStore.set(r.store.slug, s);
    }
    return [...byStore].map(([storeSlug, s]) => ({
      storeSlug,
      storeName: s.name,
      orders: s.orders.size,
      salesNaira: s.salesNaira,
    }));
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /**
   * productId → the agent whose link led to it. Only live agent accounts
   * count, and never the buyer's own code.
   */
  private async agentsBehind(dto: CreateMarketplaceOrderDto, buyerId?: string) {
    const codeByProduct = new Map<string, string>();
    for (const item of dto.items) {
      const code = item.referralCode?.trim().toUpperCase();
      if (code) codeByProduct.set(item.productId, code);
    }
    const result = new Map<string, string>();
    if (!codeByProduct.size) return result;

    const agents = await this.prisma.user.findMany({
      where: {
        referralCode: { in: [...new Set(codeByProduct.values())] },
        role: 'AGENT',
        deletedAt: null,
      },
      select: { id: true, referralCode: true },
    });
    for (const [productId, code] of codeByProduct) {
      const agent = agents.find((a) => a.referralCode === code);
      if (agent && agent.id !== buyerId) result.set(productId, agent.id);
    }
    return result;
  }

  private makeOrderNumber(): string {
    const stamp = Date.now().toString().slice(-8);
    const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
    return `PLM-${stamp}-${rand}`;
  }

  private serialize(order: any) {
    return {
      id: order.id,
      orderNumber: order.orderNumber,
      reference: order.paystackRef,
      status: order.status,
      buyerName: order.buyerName,
      buyerEmail: order.buyerEmail,
      buyerPhone: order.buyerPhone,
      address: order.address,
      city: order.city,
      state: order.state,
      notes: order.notes ?? undefined,
      subtotal: order.subtotal,
      discountNaira: order.discountNaira,
      discountCode: order.discountCode ?? undefined,
      deliveryFee: order.deliveryFee,
      platformFee: order.platformFee,
      total: order.total,
      refundedNaira: order.refundedNaira || undefined,
      paidAt: order.paidAt ?? undefined,
      placedAt: order.createdAt,
      items: Array.isArray(order.items)
        ? order.items.map((it: any) => ({
            productId: it.productId,
            storeId: it.storeId,
            storeName: it.storeName,
            name: it.name,
            image: it.image,
            unitPrice: it.unitPrice,
            quantity: it.quantity,
            options: it.options ?? undefined,
            lineTotal: it.unitPrice * it.quantity,
            deliveredAt: it.deliveredAt ?? undefined,
            // The buyer's own rating, on their view of the order.
            yourRating: it.review?.rating ?? undefined,
            // Loaded for the vendor's own order list only.
            recommendedBy: it.referredBy?.name ?? undefined,
          }))
        : [],
    };
  }
}
