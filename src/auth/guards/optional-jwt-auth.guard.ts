import { ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { Role } from '../../../generated/prisma/client';
import {
  ALLOW_UNSUBSCRIBED_AGENT,
  subscriptionRequired,
} from '../../agents/agent-subscription';
import {
  ALLOW_UNPAID_MEMBER,
  isUnpaidMember,
  membershipRequired,
} from '../../membership/membership';

/**
 * Like JwtAuthGuard but does not throw when no token is present.
 * Sets req.user if a valid token is supplied, otherwise leaves it undefined.
 * Useful for endpoints that work for both guests and authenticated users
 * (e.g. leaving a review, submitting a lead).
 */
@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  handleRequest(err: any, user: any, _info: unknown, context: ExecutionContext) {
    if (err || !user) return undefined;
    if (
      user.role === Role.AGENT &&
      !(user.agentAccessUntil && user.agentAccessUntil.getTime() > Date.now()) &&
      !this.reflector.getAllAndOverride<boolean>(ALLOW_UNSUBSCRIBED_AGENT, [
        context.getHandler(),
        context.getClass(),
      ])
    ) {
      if (context.switchToHttp().getRequest().method === 'GET') return undefined;
      throw subscriptionRequired();
    }
    // Someone who hasn't paid can look around like any visitor, and is asked to
    // pay when they try to do something.
    const request = context.switchToHttp().getRequest();
    if (
      isUnpaidMember(user, request) &&
      ![ALLOW_UNPAID_MEMBER, ALLOW_UNSUBSCRIBED_AGENT].some((key) =>
        this.reflector.getAllAndOverride<boolean>(key, [
          context.getHandler(),
          context.getClass(),
        ]),
      )
    ) {
      if (request.method === 'GET') return undefined;
      throw membershipRequired();
    }
    return user;
  }
}
