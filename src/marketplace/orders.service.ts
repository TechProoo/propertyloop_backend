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
import { CreateMarketplaceOrderDto } from './dto/create-order.dto';
import {
  commissionFor,
  deliveryFeeFor,
  paystackFeeFor,
  platformFeeFor,
  resolveCommissionPct,
  shareDeliveryFee,
} from './marketplace.constants';
import type { CurrentUserData } from '../auth/decorators/current-user.decorator';

@Injectable()
export class MarketplaceOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly paystack: PaystackService,
    private readonly payments: PaymentsService,
    private readonly config: ConfigService,
  ) {}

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

    // One product per id — collapse duplicate lines the client may have sent.
    const quantities = new Map<string, number>();
    const optionsById = new Map<string, Record<string, string> | undefined>();
    for (const item of dto.items) {
      quantities.set(
        item.productId,
        (quantities.get(item.productId) ?? 0) + item.quantity,
      );
      if (item.options) optionsById.set(item.productId, item.options);
    }
    const agentByProduct = await this.agentsBehind(dto, user?.id);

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

    const soldOut = products.find((p) => !p.inStock || !p.store.active);
    if (soldOut) {
      throw new BadRequestException(`"${soldOut.name}" is out of stock.`);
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
    const subaccountByVendor = new Map<string, string>();
    for (const b of bankAccounts) {
      if (b.paystackSubaccountCode) {
        subaccountByVendor.set(b.vendorUserId, b.paystackSubaccountCode);
      }
    }

    // Build order items with per-line commission snapshots. The commission rate
    // is resolved from the product's category (a negotiated per-store override
    // wins), so one cart can carry several rates.
    const itemsData = products.map((p) => {
      const quantity = quantities.get(p.id)!;
      const lineTotal = p.priceNaira * quantity;
      const commissionPct = resolveCommissionPct(
        p.category,
        p.store.commissionPctOverride,
      );
      const commissionNaira = commissionFor(lineTotal, commissionPct);
      const subaccount = subaccountByVendor.get(p.store.ownerUserId) ?? null;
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
        commissionPct,
        commissionNaira,
        // The store's share of the delivery fee is added below.
        deliveryShareNaira: 0,
        vendorNetNaira: lineTotal - commissionNaira,
        // Which subaccount this line's share will settle to, if any. payoutStatus
        // is resolved from this when the order is confirmed paid.
        paystackSubaccount: subaccount,
        referredByUserId: agentByProduct.get(p.id) ?? null,
      };
    });

    const subtotal = itemsData.reduce(
      (sum, it) => sum + it.unitPrice * it.quantity,
      0,
    );
    const deliveryFee = deliveryFeeFor(subtotal);
    const platformFee = platformFeeFor(subtotal);
    const total = subtotal + deliveryFee + platformFee;

    // Vendors deliver, so the delivery fee is theirs, free of commission. Each
    // store's share sits on its first line and is part of that line's net.
    const deliveryShares = shareDeliveryFee(
      deliveryFee,
      itemsData.map((it) => it.storeId),
    );
    for (const [storeId, share] of deliveryShares) {
      const line = itemsData.find((it) => it.storeId === storeId)!;
      line.deliveryShareNaira = share;
      line.vendorNetNaira += share;
    }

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
      include: { items: true },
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
        include: { items: true },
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

  /** Paid orders that contain at least one of this vendor's items. */
  async listForVendor(vendorUserId: string, page = 1, limit = 24) {
    const skip = (page - 1) * limit;
    const where: Prisma.MarketplaceOrderWhereInput = {
      status: { in: ['PAID', 'FULFILLED'] },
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
      items: orders.map((o) => this.serialize(o)),
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
    };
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
        quantity: true,
        unitPrice: true,
      },
    });
    const gross = rows.reduce((s, r) => s + r.unitPrice * r.quantity, 0);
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
      s.salesNaira += r.unitPrice * r.quantity;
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
      deliveryFee: order.deliveryFee,
      platformFee: order.platformFee,
      total: order.total,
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
            // Loaded for the vendor's own order list only.
            recommendedBy: it.referredBy?.name ?? undefined,
          }))
        : [],
    };
  }
}
