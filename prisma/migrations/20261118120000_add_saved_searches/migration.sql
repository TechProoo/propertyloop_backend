CREATE TABLE "SavedSearch" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "location" TEXT,
    "search" TEXT,
    "type" "ListingType",
    "propertyType" TEXT,
    "minPrice" BIGINT,
    "maxPrice" BIGINT,
    "minBeds" INTEGER,
    "minBaths" INTEGER,
    "sort" TEXT NOT NULL DEFAULT 'newest',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SavedSearch_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SavedSearch_price_range_check" CHECK (
      ("minPrice" IS NULL OR "minPrice" >= 0) AND
      ("maxPrice" IS NULL OR "maxPrice" >= 0) AND
      ("minPrice" IS NULL OR "maxPrice" IS NULL OR "minPrice" <= "maxPrice")
    )
);
CREATE UNIQUE INDEX "SavedSearch_userId_fingerprint_key" ON "SavedSearch"("userId", "fingerprint");
CREATE INDEX "SavedSearch_userId_createdAt_idx" ON "SavedSearch"("userId", "createdAt");
ALTER TABLE "SavedSearch" ADD CONSTRAINT "SavedSearch_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Saved searches are private and accessed through the authenticated Nest API.
-- The server's database owner can query them; direct Supabase client roles
-- receive no access in the absence of a row-level policy.
ALTER TABLE "SavedSearch" ENABLE ROW LEVEL SECURITY;
