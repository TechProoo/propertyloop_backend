-- Which period end an agent was last reminded about, so each gets one email.
ALTER TABLE "AgentProfile" ADD COLUMN "renewalReminderFor" TIMESTAMP(3);
