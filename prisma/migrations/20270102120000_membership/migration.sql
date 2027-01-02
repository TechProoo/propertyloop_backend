-- The monthly plan for buyers and marketplace sellers.
CREATE TABLE "Membership" (
    "userId" TEXT NOT NULL,
    "paidUntil" TIMESTAMP(3),
    "reminderFor" TIMESTAMP(3),
    "checkoutReference" TEXT,
    "checkoutUrl" TEXT,
    CONSTRAINT "Membership_pkey" PRIMARY KEY ("userId")
);
CREATE UNIQUE INDEX "Membership_checkoutReference_key" ON "Membership"("checkoutReference");
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "MembershipPayment" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "amountKobo" INTEGER NOT NULL,
    "paystackRef" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MembershipPayment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MembershipPayment_paystackRef_key" ON "MembershipPayment"("paystackRef");
CREATE INDEX "MembershipPayment_userId_createdAt_idx" ON "MembershipPayment"("userId", "createdAt");
ALTER TABLE "MembershipPayment" ADD CONSTRAINT "MembershipPayment_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
