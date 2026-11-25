import { HttpException, HttpStatus } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import {
  Role,
  SubscriptionStatus,
  SubscriptionTier,
} from '../../generated/prisma/client';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { agentAccessUntil, AllowUnsubscribedAgent } from './agent-subscription';

describe('agent subscription access', () => {
  const guard = new JwtAuthGuard(new Reflector());
  const handler = () => undefined;
  const billingHandler = () => undefined;
  const descriptor = { value: billingHandler };
  AllowUnsubscribedAgent()({}, 'billing', descriptor);
  const context = (route = handler) =>
    new ExecutionContextHost([], class Controller {}, route);
  const now = new Date('2026-11-25T00:00:00Z');
  const future = new Date('2026-12-25T00:00:00Z');

  beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(now.getTime()));
  afterEach(() => jest.restoreAllMocks());

  it.each([SubscriptionTier.FREE, SubscriptionTier.FOUNDING])(
    'requires payment for an agent with the %s tier',
    (tier) => {
      const accessUntil = agentAccessUntil({
        subscriptionTier: tier,
        subscriptionStatus: SubscriptionStatus.ACTIVE,
        subscriptionRenewsAt: future,
      });
      expect(accessUntil).toBeNull();
    },
  );

  it('allows an agent who has cancelled renewal to use the rest of the paid period', () => {
    const accessUntil = agentAccessUntil({
      subscriptionTier: SubscriptionTier.MONTHLY,
      subscriptionStatus: SubscriptionStatus.CANCELLED,
      subscriptionRenewsAt: future,
    });
    const session = { role: Role.AGENT, agentAccessUntil: accessUntil };
    expect(guard.handleRequest(null, session, null, context())).toEqual(
      session,
    );
  });

  it('requires payment as soon as the paid period ends', () => {
    const session = { role: Role.AGENT, agentAccessUntil: now };
    try {
      guard.handleRequest(null, session, null, context());
      throw new Error('Expected the agent session to be rejected');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(
        HttpStatus.PAYMENT_REQUIRED,
      );
    }
  });

  it('lets an unpaid agent reach billing', () => {
    const session = { role: Role.AGENT, agentAccessUntil: null };
    expect(
      guard.handleRequest(null, session, null, context(billingHandler)),
    ).toEqual(session);
  });

  it.each([Role.BUYER, Role.VENDOR, Role.ADMIN])(
    'does not bill %s accounts',
    (role) => {
      const session = { role, agentAccessUntil: null };
      expect(guard.handleRequest(null, session, null, context())).toEqual(
        session,
      );
    },
  );
});
