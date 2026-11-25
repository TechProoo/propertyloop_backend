ALTER TYPE "SubscriptionTier" ADD VALUE 'MONTHLY';

CREATE TABLE "AgentSubscriptionCheckout" (
    "agentProfileId" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "paymentUrl" TEXT NOT NULL,
    CONSTRAINT "AgentSubscriptionCheckout_pkey" PRIMARY KEY ("agentProfileId"),
    CONSTRAINT "AgentSubscriptionCheckout_agentProfileId_fkey"
        FOREIGN KEY ("agentProfileId") REFERENCES "AgentProfile"("id")
        ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "AgentSubscriptionCheckout_reference_key"
    ON "AgentSubscriptionCheckout"("reference");
