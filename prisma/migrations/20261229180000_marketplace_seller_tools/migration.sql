-- Sellers set their own delivery price.
ALTER TABLE "MarketplaceStore" ADD COLUMN "deliveryFeeNaira" INTEGER NOT NULL DEFAULT 5000;
ALTER TABLE "MarketplaceStore" ADD COLUMN "freeDeliveryFrom" INTEGER DEFAULT 250000;

-- Store discount codes at checkout.
ALTER TABLE "MarketplaceOrder" ADD COLUMN "discountNaira" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "MarketplaceOrder" ADD COLUMN "discountCode" TEXT;
ALTER TABLE "MarketplaceOrderItem" ADD COLUMN "discountNaira" INTEGER NOT NULL DEFAULT 0;

-- Sellers mark orders delivered.
ALTER TABLE "MarketplaceOrderItem" ADD COLUMN "deliveredAt" TIMESTAMP(3);

-- Ratings from buyers whose order was delivered.
CREATE TABLE "MarketplaceReview" (
    "id" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "comment" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketplaceReview_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MarketplaceReview_orderItemId_key" ON "MarketplaceReview"("orderItemId");
CREATE INDEX "MarketplaceReview_productId_idx" ON "MarketplaceReview"("productId");
CREATE INDEX "MarketplaceReview_storeId_idx" ON "MarketplaceReview"("storeId");
ALTER TABLE "MarketplaceReview" ADD CONSTRAINT "MarketplaceReview_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "MarketplaceOrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MarketplaceReview" ADD CONSTRAINT "MarketplaceReview_productId_fkey" FOREIGN KEY ("productId") REFERENCES "MarketplaceProduct"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MarketplaceReview" ADD CONSTRAINT "MarketplaceReview_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "MarketplaceStore"("id") ON DELETE CASCADE ON UPDATE CASCADE;
