-- Which agent's store link an order line came from.
ALTER TABLE "MarketplaceOrderItem" ADD COLUMN "referredByUserId" TEXT;
CREATE INDEX "MarketplaceOrderItem_referredByUserId_idx" ON "MarketplaceOrderItem"("referredByUserId");
ALTER TABLE "MarketplaceOrderItem" ADD CONSTRAINT "MarketplaceOrderItem_referredByUserId_fkey"
    FOREIGN KEY ("referredByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
