import { MarketplaceOrdersService } from './orders.service';
import { shareDeliveryFee } from './marketplace.constants';

type P = { id: string; store: string; price: number };

async function buy(products: P[], banks: string[]) {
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
          category: 'Furniture',
          priceNaira: p.price,
          inStock: true,
          store: { name: p.store, active: true, ownerUserId: 'v-' + p.store, commissionPctOverride: null },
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
  const service = new MarketplaceOrdersService(prisma as any, paystack as any, {} as any, { get: () => 'https://x' } as any);
  await service.createAndInitialize({
    buyerName: 'A',
    buyerEmail: 'a@b.co',
    buyerPhone: '0800',
    address: 'x',
    city: 'Lagos',
    state: 'Lagos',
    items: products.map((p) => ({ productId: p.id, quantity: 1 })),
  } as any);
  const order = create.mock.calls[0][0].data;
  const charge = paystack.initializeTransaction.mock.calls[0][0];
  return { order, lines: order.items.create, charge };
}

describe('delivery fee goes to the vendor', () => {
  it('pays one store its sale less commission, plus the whole delivery fee', async () => {
    const { order, lines, charge } = await buy([{ id: '1', store: 'a', price: 100_000 }], ['a']);
    expect(order.total).toBe(106_500); // what the buyer pays has not changed
    expect(lines[0]).toMatchObject({ commissionNaira: 7_000, deliveryShareNaira: 5_000, vendorNetNaira: 98_000 });
    expect(charge.split.subaccounts).toEqual([{ subaccount: 'ACCT_a', share: 98_000 * 100 }]);
  });

  it('counts the fee once for a store with several lines', async () => {
    const { lines, charge } = await buy(
      [{ id: '1', store: 'a', price: 50_000 }, { id: '2', store: 'a', price: 50_000 }],
      ['a'],
    );
    expect(lines.map((l: any) => l.deliveryShareNaira)).toEqual([5_000, 0]);
    expect(charge.split.subaccounts[0].share).toBe(98_000 * 100);
  });

  it('shares it between stores, whether or not each has a bank', async () => {
    const { lines, charge } = await buy(
      [{ id: '1', store: 'a', price: 50_000 }, { id: '2', store: 'b', price: 50_000 }],
      ['a'],
    );
    expect(lines.map((l: any) => l.vendorNetNaira)).toEqual([49_000, 49_000]);
    expect(charge.split.subaccounts).toEqual([{ subaccount: 'ACCT_a', share: 49_000 * 100 }]);
  });

  it('never loses or invents a naira', () => {
    const shares = [...shareDeliveryFee(5_000, ['a', 'b', 'c', 'a']).values()];
    expect(shares).toEqual([1_667, 1_667, 1_666]);
  });

  it('adds nothing when delivery is free', async () => {
    const { lines } = await buy([{ id: '1', store: 'a', price: 250_000 }], ['a']);
    expect(lines[0]).toMatchObject({ deliveryShareNaira: 0, vendorNetNaira: 232_500 });
  });

  it('owes the vendor in full instead of splitting when our cut is below the Paystack fee', async () => {
    const { lines, charge } = await buy([{ id: '1', store: 'a', price: 1_000 }], ['a']);
    expect(charge.split).toBeUndefined();
    expect(lines[0]).toMatchObject({ paystackSubaccount: null, vendorNetNaira: 5_930 });
  });
});
