-- The delivery fee now goes to the vendors in the order.
ALTER TABLE "MarketplaceOrderItem" ADD COLUMN "deliveryShareNaira" INTEGER NOT NULL DEFAULT 0;
