import { HttpException, HttpStatus, SetMetadata } from '@nestjs/common';
import {
  SubscriptionStatus,
  SubscriptionTier,
} from '../../generated/prisma/client';

/** Promo price: ₦5,000 (was ₦50,000). Must equal the Paystack plan amount. */
export const AGENT_MONTHLY_AMOUNT_KOBO = 500_000;
export const AGENT_MONTHLY_PLAN_KEY = 'PAYSTACK_PLAN_AGENT_MONTHLY';
/** Ways to pay for the plan. Add 'card' to take cards again: they renew monthly. */
export const AGENT_CHECKOUT_CHANNELS = ['bank_transfer'];
/** Stored on each checkout, so links made for other methods can be replaced. */
export const AGENT_CHECKOUT_KEY = AGENT_CHECKOUT_CHANNELS.join(',');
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

/** How long before the end of a paid month an agent is reminded and can pay. */
export const RENEWAL_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

/** True when the paid month ends within the window and no card will renew it. */
export function canPayAhead(
  profile: Parameters<typeof agentAccessUntil>[0] & {
    paystackSubscriptionCode: string | null;
  },
  now = Date.now(),
): boolean {
  const left = (agentAccessUntil(profile)?.getTime() ?? 0) - now;
  const renewsItself =
    !!profile.paystackSubscriptionCode &&
    profile.subscriptionStatus === SubscriptionStatus.ACTIVE;
  return left > 0 && left <= RENEWAL_WINDOW_MS && !renewsItself;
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
