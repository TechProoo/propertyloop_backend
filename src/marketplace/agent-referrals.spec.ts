import { MarketplaceOrdersService } from './orders.service';

const product = (id: string, storeId: string) => ({
  id,
  storeId,
  name: id,
  coverImage: 'x',
  category: 'Furniture',
  priceNaira: 100_000,
  stockQty: null,
  inStock: true,
  store: { name: storeId, active: true, ownerUserId: 'v-' + storeId, commissionPctOverride: null, deliveryFeeNaira: 5_000, freeDeliveryFrom: null },
});

function setup(agents: { id: string; referralCode: string }[] = []) {
  const create = jest.fn(({ data }) => Promise.resolve({ id: 'o1', ...data }));
  const prisma = {
    marketplaceProduct: {
      findMany: jest.fn(({ where }) =>
        Promise.resolve(where.id.in.map((id: string) => product(id, 's' + id))),
      ),
    },
    vendorBankAccount: { findMany: jest.fn().mockResolvedValue([]) },
    user: { findMany: jest.fn().mockResolvedValue(agents) },
    marketplaceOrder: { create },
    marketplaceOrderItem: { findMany: jest.fn() },
  };
  const paystack = {
    initializeTransaction: jest.fn().mockResolvedValue({ authorization_url: 'u' }),
  };
  const service = new MarketplaceOrdersService(
    prisma as any,
    paystack as any,
    {} as any,
    { get: () => 'https://x' } as any,
    {} as any,
    {} as any,
  );
  return { service, prisma, create, paystack };
}

const order = (items: any[]) => ({
  buyerName: 'A',
  buyerEmail: 'a@b.co',
  buyerPhone: '0800',
  address: 'x',
  city: 'Lagos',
  state: 'Lagos',
  items,
});
const lines = (create: jest.Mock) => create.mock.calls[0][0].data.items.create;

describe('agent store links', () => {
  it('credits the agent on the lines from the store they shared, and no others', async () => {
    const { service, create, prisma } = setup([{ id: 'agent1', referralCode: 'ABC123' }]);
    await service.createAndInitialize(
      order([
        { productId: '1', quantity: 1, referralCode: ' abc123 ' },
        { productId: '2', quantity: 1 },
      ]),
    );
    expect(lines(create).map((l: any) => l.referredByUserId)).toEqual(['agent1', null]);
    expect(prisma.user.findMany.mock.calls[0][0].where).toMatchObject({
      role: 'AGENT',
      deletedAt: null,
    });
  });

  it('still sells when the code is unknown', async () => {
    const { service, create } = setup([]);
    await expect(
      service.createAndInitialize(order([{ productId: '1', quantity: 1, referralCode: 'NOPE' }])),
    ).resolves.toMatchObject({ paymentUrl: 'u' });
    expect(lines(create)[0].referredByUserId).toBeNull();
  });

  it('does not credit an agent for buying through their own link', async () => {
    const { service, create } = setup([{ id: 'agent1', referralCode: 'ABC123' }]);
    await service.createAndInitialize(
      order([{ productId: '1', quantity: 1, referralCode: 'ABC123' }]),
      { id: 'agent1' } as any,
    );
    expect(lines(create)[0].referredByUserId).toBeNull();
  });

  it('charges the same and pays the vendor the same with or without a code', async () => {
    const money = async (referralCode?: string) => {
      const { service, create, paystack } = setup([{ id: 'agent1', referralCode: 'ABC123' }]);
      await service.createAndInitialize(order([{ productId: '1', quantity: 2, referralCode }]));
      const { vendorNetNaira, commissionNaira } = lines(create)[0];
      return [paystack.initializeTransaction.mock.calls[0][0].amount, vendorNetNaira, commissionNaira];
    };
    expect(await money('ABC123')).toEqual(await money());
  });

  it('counts an order once per store, however many lines it has', async () => {
    const { service, prisma } = setup();
    const store = { slug: 'tiles', name: 'Tiles' };
    prisma.marketplaceOrderItem.findMany.mockResolvedValue([
      { orderId: 'o1', quantity: 2, unitPrice: 5_000, discountNaira: 0, store },
      { orderId: 'o1', quantity: 1, unitPrice: 1_000, discountNaira: 0, store },
      { orderId: 'o2', quantity: 1, unitPrice: 4_000, discountNaira: 0, store },
    ]);
    expect(await service.referredByAgent('agent1')).toEqual([
      { storeSlug: 'tiles', storeName: 'Tiles', orders: 2, salesNaira: 15_000 },
    ]);
    expect(prisma.marketplaceOrderItem.findMany.mock.calls[0][0].where.order.status.in).toEqual([
      'PAID',
      'FULFILLED',
    ]);
  });
});
