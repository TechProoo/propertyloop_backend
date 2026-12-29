import { MarketplaceOrdersService } from './orders.service';
import { resolveCommissionPct } from './marketplace.constants';

type Store = Partial<{
  category: string;
  deliveryFeeNaira: number;
  freeDeliveryFrom: number | null;
  promo: unknown;
}>;
type P = { id: string; store: string; price: number; stockQty?: number; category?: string };

function shop(products: P[], stores: Record<string, Store> = {}, banks: string[] = []) {
  const create = jest.fn(({ data }) => Promise.resolve({ id: 'o1', ...data }));
  const paystack = {
    initializeTransaction: jest.fn().mockResolvedValue({ authorization_url: 'u' }),
  };
  const prisma = {
    marketplaceProduct: {
      findMany: jest.fn().mockResolvedValue(
        products.map((p) => ({
          id: p.id,
          storeId: p.store,
          name: p.id,
          coverImage: 'x',
          category: p.category ?? 'Anything',
          priceNaira: p.price,
          inStock: true,
          stockQty: p.stockQty ?? null,
          store: {
            slug: p.store,
            name: p.store,
            active: true,
            ownerUserId: 'v-' + p.store,
            category: 'Furniture & Interiors',
            commissionPctOverride: null,
            deliveryFeeNaira: 5_000,
            freeDeliveryFrom: 250_000,
            promo: null,
            ...stores[p.store],
          },
        })),
      ),
    },
    vendorBankAccount: {
      findMany: jest.fn().mockResolvedValue(
        banks.map((s) => ({ vendorUserId: 'v-' + s, paystackSubaccountCode: 'ACCT_' + s })),
      ),
    },
    marketplaceOrder: { create },
  };
  const service = new MarketplaceOrdersService(
    prisma as any, paystack as any, {} as any, { get: () => 'https://x' } as any, {} as any, {} as any,
  );
  const items = products.map((p) => ({ productId: p.id, quantity: 1 }));
  const buy = async (extra: object = {}, quantity = 1) => {
    await service.createAndInitialize({
      buyerName: 'A', buyerEmail: 'a@b.co', buyerPhone: '0800', address: 'x', city: 'Lagos', state: 'Lagos',
      items: items.map((i) => ({ ...i, quantity })),
      ...extra,
    } as any);
    const order = create.mock.calls[0][0].data;
    return { order, lines: order.items.create, charge: paystack.initializeTransaction.mock.calls[0][0] };
  };
  return { service, items, buy, paystack };
}

describe('delivery is set by the seller', () => {
  it("charges the store's own price and pays all of it to the vendor", async () => {
    const { order, lines, charge } = await shop(
      [{ id: '1', store: 'a', price: 100_000 }], { a: { deliveryFeeNaira: 12_000 } }, ['a'],
    ).buy();
    expect(order).toMatchObject({ subtotal: 100_000, deliveryFee: 12_000, platformFee: 1_500, total: 113_500 });
    expect(lines[0]).toMatchObject({ commissionNaira: 7_000, deliveryShareNaira: 12_000, vendorNetNaira: 105_000 });
    expect(charge.amount).toBe(113_500 * 100);
    expect(charge.split.subaccounts).toEqual([{ subaccount: 'ACCT_a', share: 105_000 * 100 }]);
  });

  it('charges each store once, and gives each its own fee', async () => {
    const { order, lines } = await shop(
      [
        { id: '1', store: 'a', price: 50_000 },
        { id: '2', store: 'a', price: 50_000 },
        { id: '3', store: 'b', price: 50_000 },
      ],
      { a: { deliveryFeeNaira: 3_000 }, b: { deliveryFeeNaira: 8_000 } },
    ).buy();
    expect(order.deliveryFee).toBe(11_000);
    expect(lines.map((l: any) => l.deliveryShareNaira)).toEqual([3_000, 0, 8_000]);
  });

  it.each([
    ['free from the amount the seller chose', { freeDeliveryFrom: 40_000 }, 0],
    ['charged below it', { freeDeliveryFrom: 60_000 }, 5_000],
    ['charged on any size when the offer is off', { freeDeliveryFrom: null }, 5_000],
    ['free when the fee is 0', { deliveryFeeNaira: 0, freeDeliveryFrom: null }, 0],
  ])('is %s', async (_name, store, fee) => {
    const { order } = await shop([{ id: '1', store: 'a', price: 50_000 }], { a: store }).buy();
    expect(order.deliveryFee).toBe(fee);
  });

  it('owes the vendor in full instead of splitting when our cut is below the Paystack fee', async () => {
    const { lines, charge } = await shop([{ id: '1', store: 'a', price: 1_000 }], {}, ['a']).buy();
    expect(charge.split).toBeUndefined();
    expect(lines[0]).toMatchObject({ paystackSubaccount: null, vendorNetNaira: 5_930 });
  });
});

describe('discount codes', () => {
  const promo = { title: 'Sale', subtitle: '', code: 'MOVEIN', percentOff: 10 };
  const two: P[] = [
    { id: '1', store: 'a', price: 100_000 },
    { id: '2', store: 'b', price: 100_000 },
  ];

  it("takes the percent off that store's items only, before commission", async () => {
    const { order, lines } = await shop(two, { a: { promo } }).buy({ discountCode: ' movein ' });
    expect(order).toMatchObject({
      subtotal: 200_000, discountNaira: 10_000, discountCode: 'MOVEIN', platformFee: 2_850, total: 202_850,
    });
    expect(lines[0]).toMatchObject({ discountNaira: 10_000, commissionNaira: 6_300, vendorNetNaira: 88_700 });
    expect(lines[1]).toMatchObject({ discountNaira: 0, vendorNetNaira: 98_000 });
  });

  it.each([
    ['a wrong code', promo, 'NOPE'],
    ['a code with no percent set', { ...promo, percentOff: undefined }, 'MOVEIN'],
    ['an impossible percent', { ...promo, percentOff: 100 }, 'MOVEIN'],
  ])('refuses %s', async (_name, p, discountCode) => {
    const { buy, paystack } = shop(two, { a: { promo: p } });
    await expect(buy({ discountCode })).rejects.toThrow('code does not work');
    expect(paystack.initializeTransaction).not.toHaveBeenCalled();
  });

  it('shows the same total in the quote as the order charges', async () => {
    const s = shop(two, { a: { promo, deliveryFeeNaira: 1_234 } });
    const quote = await s.service.quote({ items: s.items, discountCode: 'MOVEIN' });
    const { order } = await s.buy({ discountCode: 'MOVEIN', expectedTotal: quote.total });
    expect(order.total).toBe(quote.total);
  });
});

it('refuses to charge a total the buyer was not shown', async () => {
  const { buy, paystack } = shop([{ id: '1', store: 'a', price: 100_000 }]);
  await expect(buy({ expectedTotal: 99 })).rejects.toThrow('The total is now ₦106,500');
  expect(paystack.initializeTransaction).not.toHaveBeenCalled();
});

it('does not sell more than the seller has', async () => {
  const p = { id: '1', store: 'a', price: 1_000, stockQty: 2 };
  await expect(shop([p]).buy({}, 3)).rejects.toThrow('Only 2 of "1" left');
  await expect(shop([p]).buy({}, 2)).resolves.toBeDefined();
});

describe('commission follows what the store sells', () => {
  it('charges building materials 5% whatever heading the product is under', async () => {
    const { lines } = await shop(
      [{ id: '1', store: 'a', price: 100_000, category: 'Tiles' }], { a: { category: 'Building Materials' } },
    ).buy();
    expect(lines[0]).toMatchObject({ commissionPct: 5, commissionNaira: 5_000 });
  });

  it.each([
    ['Building Materials', null, 5], ['Smart Home', null, 5], ['Appliances', null, 5],
    ['Furniture & Interiors', null, 7], ['Other', null, 7], ['Furniture & Interiors', 3, 3],
  ])('%s with override %s pays %s%%', (category, override, pct) =>
    expect(resolveCommissionPct(category, override)).toBe(pct),
  );
});
