import { HttpException, HttpStatus, SetMetadata } from '@nestjs/common';
import {
  SubscriptionStatus,
  SubscriptionTier,
} from '../../generated/prisma/client';

/** Promo price: ₦5,000 (was ₦50,000). Must equal the Paystack plan amount. */
export const AGENT_MONTHLY_AMOUNT_KOBO = 500_000;
export const AGENT_MONTHLY_PLAN_KEY = 'PAYSTACK_PLAN_AGENT_MONTHLY';
/**
 * Marks a checkout that takes every Paystack payment method. Paystack can only
 * renew a card, so the plan is attached after a card payment, not at checkout.
 */
export const ANY_METHOD_CHECKOUT = 'any_method';
export const ALLOW_UNSUBSCRIBED_AGENT = 'allowUnsubscribedAgent';
export const AllowUnsubscribedAgent = () =>
  SetMetadata(ALLOW_UNSUBSCRIBED_AGENT, true);

export const agentSubscriptionSelect = {
  subscriptionTier: true,
  subscriptionStatus: true,
  subscriptionRenewsAt: true,
} as const;

export function agentAccessUntil(
  profile?: {
    subscriptionTier: SubscriptionTier | null;
    subscriptionStatus: SubscriptionStatus | null;
    subscriptionRenewsAt: Date | null;
  } | null,
): Date | null {
  if (
    !profile?.subscriptionTier ||
    profile.subscriptionTier === SubscriptionTier.FREE ||
    profile.subscriptionTier === SubscriptionTier.FOUNDING ||
    (profile.subscriptionStatus !== SubscriptionStatus.ACTIVE &&
      profile.subscriptionStatus !== SubscriptionStatus.CANCELLED)
  )
    return null;

  return profile.subscriptionRenewsAt;
}

export function subscriptionRequired() {
  return new HttpException(
    {
      code: 'AGENT_SUBSCRIPTION_REQUIRED',
      message: 'An active agent subscription is required.',
    },
    HttpStatus.PAYMENT_REQUIRED,
  );
}
