import { MarketplaceDisputesService } from './disputes.service';
import { MarketplaceProductsService } from './products.service';
import { MarketplaceOrdersService } from './orders.service';
import { MarketplaceReviewsService } from './reviews.service';
import { MarketplaceStoresService } from './stores.service';
import { PaymentsService } from '../payments/payments.service';

/** Tiny in-memory tables, enough for the updateMany calls these paths make. */
function db(state: { order: any; items: any[]; products?: any[]; stores?: any[]; users?: any[] }) {
  const ok = (row: any, where: any): boolean =>
    Object.entries(where).every(([k, v]: any) => {
      if (k === 'orderId') return true;
      if (v && typeof v === 'object') {
        if ('not' in v) return row[k] !== v.not;
        if ('lte' in v) return row[k] !== null && row[k] <= v.lte;
        if ('in' in v) return v.in.includes(row[k]);
      }
      return row[k] === v;
    });
  const table = (rows: any[]) => ({
    updateMany: async ({ where, data }: any) => {
      const hit = rows.filter((r) => ok(r, where));
      for (const r of hit)
        for (const [k, v] of Object.entries<any>(data))
          r[k] = v?.decrement ? r[k] - v.decrement : v?.increment ? r[k] + v.increment : v;
      return { count: hit.length };
    },
    count: async ({ where }: any) => rows.filter((r) => ok(r, where)).length,
  });
  const prisma: any = {
    marketplaceOrder: {
      ...table([state.order]),
      findUnique: async () => ({ ...state.order, items: state.items }),
      findFirst: async ({ where }: any) => {
        const mine = state.items.filter((i) => i.vendorUserId === where.items.some.vendorUserId);
        return mine.length ? { ...state.order, items: mine } : null;
      },
    },
    marketplaceOrderItem: table(state.items),
    marketplaceProduct: table(state.products ?? []),
    marketplaceStore: table(state.stores ?? []),
    user: { findMany: async () => state.users ?? [] },
  };
  prisma.$transaction = (fn: any) => fn(prisma);
  return prisma;
}

describe('stock after a sale', () => {
  const pay = (state: any) => {
    const notify = jest.fn();
    const sendEmail = jest.fn().mockResolvedValue(undefined);
    const service = new PaymentsService(
      db(state),
      { verifyTransaction: async () => ({ status: 'success', amount: 100 * state.order.total }) } as any,
      { get: () => 'https://x' } as any,
      { notify } as any,
      undefined,
      { sendEmail } as any,
    );
    return { notify, sendEmail, run: () => service.handleMarketplaceChargeSuccess('ref') };
  };
  const sale = () => ({
    order: { id: 'o', orderNumber: 'PLM-1', status: 'PENDING', total: 10, buyerName: 'Bola' },
    items: [
      { productId: 'counted', quantity: 2, vendorUserId: 'v', name: 'Chair', storeName: 'S', vendorNetNaira: 1, paystackSubaccount: null },
      { productId: 'last', quantity: 1, vendorUserId: 'v', name: 'Lamp', storeName: 'S', vendorNetNaira: 1, paystackSubaccount: null },
      { productId: 'toOrder', quantity: 1, vendorUserId: 'v', name: 'Table', storeName: 'S', vendorNetNaira: 1, paystackSubaccount: null },
    ],
    products: [
      { id: 'counted', stockQty: 5, inStock: true },
      { id: 'last', stockQty: 1, inStock: true },
      { id: 'toOrder', stockQty: null, inStock: true },
    ],
  });

  it('goes down, marks the last one sold out, and leaves uncounted products alone', async () => {
    const state = sale();
    const { run, notify } = pay(state);
    await run();
    expect(state.products).toEqual([
      { id: 'counted', stockQty: 3, inStock: true },
      { id: 'last', stockQty: 0, inStock: false },
      { id: 'toOrder', stockQty: null, inStock: true },
    ]);
    expect(notify.mock.calls[0][0].body).toContain('Lamp is now sold out.');
    expect(notify.mock.calls[0][0].body).not.toContain('Chair is now');
  });

  it.each([
    [{ id: 'bank' }, null, 'We will send it to your bank'],
    [null, null, 'Add your bank details'],
    [{ id: 'bank' }, 'ACCT', 'Paystack is sending your share'],
  ])('emails the seller what sold, where to take it, and how they are paid', async (vendorBankAccount, sub, line) => {
    const base = sale();
    const state = {
      ...base,
      order: { ...base.order, address: '1 Test St', city: 'Lekki', state: 'Lagos', buyerPhone: '0803' },
      items: [
        ...base.items.map((i) => ({ ...i, paystackSubaccount: sub })),
        { productId: 'z', quantity: 1, vendorUserId: 'other', name: 'Secret', storeName: 'Z', vendorNetNaira: 1, paystackSubaccount: null },
      ],
      users: [{ id: 'v', name: 'Ada Obi', email: 'ada@x.co', vendorBankAccount }],
    };
    const { run, sendEmail } = pay(state);
    await run();
    await new Promise((r) => setImmediate(r));
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const { to, text } = sendEmail.mock.calls[0][0];
    expect(to).toBe('ada@x.co');
    for (const part of ['2 x Chair, 1 x Lamp, 1 x Table', '1 Test St, Lekki, Lagos', '0803', line, 'https://x/marketplace/vendor'])
      expect(text).toContain(part);
    expect(text).not.toContain('Secret');
  });

  it('counts a sale once when Paystack and the buyer both confirm it together', async () => {
    const state = sale();
    const { run, notify } = pay(state);
    await Promise.all([run(), run()]);
    expect(state.products[0].stockQty).toBe(3);
    expect(notify).toHaveBeenCalledTimes(1);
  });
});

describe('marking an order delivered', () => {
  const setup = (status = 'PAID') => {
    const state = {
      order: { id: 'o', orderNumber: 'PLM-1', status, buyerUserId: 'b', buyerName: 'Bola A', buyerEmail: 'b@x.co' },
      items: [
        { vendorUserId: 'v1', storeId: 's1', storeName: 'One', deliveredAt: null as Date | null },
        { vendorUserId: 'v2', storeId: 's2', storeName: 'Two', deliveredAt: null as Date | null },
      ],
      stores: [{ id: 's1', ordersFulfilled: 0 }, { id: 's2', ordersFulfilled: 0 }],
    };
    const notify = jest.fn();
    const sendEmail = jest.fn().mockResolvedValue(undefined);
    const service = new MarketplaceOrdersService(
      db(state), {} as any, {} as any, { get: () => 'https://x' } as any, { notify } as any, { sendEmail } as any,
    );
    return { state, notify, sendEmail, service };
  };

  it("covers only that vendor's items; the order is done when every store has delivered", async () => {
    const { state, service, notify, sendEmail } = setup();
    await service.markDelivered('v1', 'o');
    expect(state.items.map((i) => !!i.deliveredAt)).toEqual([true, false]);
    expect(state.order.status).toBe('PAID');
    await service.markDelivered('v1', 'o'); // tapping twice changes nothing
    expect(state.stores[0].ordersFulfilled).toBe(1);
    expect(notify).toHaveBeenCalledTimes(1);
    await service.markDelivered('v2', 'o');
    expect(state.order.status).toBe('FULFILLED');
    await new Promise((r) => setImmediate(r));
    expect(sendEmail.mock.calls[0][0].text).toContain('https://x/marketplace/order/PLM-1');
  });

  it.each([['someone else', 'PAID', 'v9'], ['a disputed order', 'DISPUTED', 'v1'], ['a refunded order', 'REFUNDED', 'v1']])(
    'refuses %s', async (_n, status, vendor) => {
      const { service, state } = setup(status);
      await expect(service.markDelivered(vendor, 'o')).rejects.toThrow();
      expect(state.items.some((i) => i.deliveredAt)).toBe(false);
    },
  );
});

describe('refunding an order', () => {
  it.each([[undefined, 'do not send it'], [4, '₦4 of order PLM-1']])('tells the seller (%s)', async (refundNaira, line) => {
    const notify = jest.fn();
    const sendEmail = jest.fn().mockResolvedValue(undefined);
    const order = { id: 'o', orderNumber: 'PLM-1', status: 'PAID', total: 10, refundedNaira: 0, buyerName: 'Bola', items: [{ vendorUserId: 'v' }, { vendorUserId: 'v' }] };
    const service = new MarketplaceDisputesService(
      {
        marketplaceOrder: { findUnique: async () => order, update: jest.fn() },
        marketplaceOrderItem: { updateMany: jest.fn() },
        user: { findMany: async () => [{ id: 'v', name: 'Ada', email: 'ada@x.co' }] },
        $transaction: async () => [],
      } as any,
      { refundTransaction: jest.fn() } as any,
      { notify } as any,
      {} as any,
      { sendEmail } as any,
      { get: () => 'https://x' } as any,
    );
    await service.refundOrder('o', { refundNaira });
    await new Promise((r) => setImmediate(r));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0].text).toContain(line);
  });
});

describe("the seller's own product list", () => {
  it('leaves out what they removed', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    await new MarketplaceProductsService({ marketplaceProduct: { findMany } } as any).listForStore('s');
    expect(findMany.mock.calls[0][0].where).toEqual({ storeId: 's', active: true });
  });
});

describe('rating a purchase', () => {
  const setup = (over: { deliveredAt?: Date | null; buyerUserId?: string | null; clash?: boolean } = {}) => {
    const tx = {
      marketplaceReview: {
        create: over.clash ? jest.fn().mockRejectedValue({ code: 'P2002' }) : jest.fn(),
        aggregate: jest.fn().mockResolvedValue({ _avg: { rating: 4.5 }, _count: 2 }),
      },
      marketplaceProduct: { update: jest.fn() },
      marketplaceStore: { update: jest.fn() },
    };
    const item = { id: 'i', productId: 'p', storeId: 's', vendorUserId: 'v', deliveredAt: over.deliveredAt === undefined ? new Date() : over.deliveredAt };
    const prisma = {
      marketplaceOrder: {
        findUnique: async () => ({ buyerUserId: over.buyerUserId === undefined ? 'b' : over.buyerUserId, buyerName: 'Bola Adeyemi', items: [item] }),
      },
      $transaction: (fn: any) => fn(tx),
    };
    return { tx, service: new MarketplaceReviewsService(prisma as any) };
  };
  const dto = { productId: 'p', rating: 5, comment: ' Lovely ' };

  it('saves it under a short name and updates the product and store averages', async () => {
    const { tx, service } = setup();
    await service.create('PLM-1', dto, { id: 'b' } as any);
    expect(tx.marketplaceReview.create.mock.calls[0][0].data).toMatchObject({ authorName: 'Bola A.', rating: 5, comment: 'Lovely' });
    expect(tx.marketplaceProduct.update.mock.calls[0][0].data).toEqual({ rating: 4.5, reviewsCount: 2 });
    expect(tx.marketplaceStore.update.mock.calls[0][0].data).toEqual({ rating: 4.5, reviewsCount: 2 });
  });

  it.each([
    ['before delivery', { deliveredAt: null }, 'b', 'once it is delivered'],
    ["on someone else's order", {}, 'x', 'not found'],
    ['when signed out of the account that ordered', {}, undefined, 'not found'],
    ['by the seller, on a guest order', { buyerUserId: null }, 'v', 'your own store'],
    ['twice', { clash: true }, 'b', 'already rated'],
  ])('is refused %s', async (_n, over, id, message) => {
    const { service } = setup(over);
    await expect(service.create('PLM-1', dto, id ? ({ id } as any) : undefined)).rejects.toThrow(message);
  });
});

describe('store promotion', () => {
  const save = async (promo: unknown) => {
    const update = jest.fn(({ data }) => Promise.resolve(data));
    const prisma = { marketplaceStore: { findFirst: async () => ({ id: 's' }), update } };
    await new MarketplaceStoresService(prisma as any).upsertMyStore('v', { name: 'x', promo } as any);
    return update.mock.calls[0][0].data.promo;
  };
  it('keeps a valid percent, and can be left alone or removed', async () => {
    expect(await save({ title: 'Sale', subtitle: '', code: 'ab', percentOff: 15 })).toEqual({ title: 'Sale', subtitle: '', code: 'AB', percentOff: 15 });
    expect(await save(undefined)).toBeUndefined();
    expect(await save(null)).toBeDefined();
  });
  it.each([0, 91, 5.5, 'x'])('refuses %s%% off', async (percentOff) => {
    await expect(save({ title: 'Sale', code: 'AB', percentOff })).rejects.toThrow('between 1% and 90%');
  });
});
