import { ExecutionContext, Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Role } from '../../../generated/prisma/client';
import { subscriptionRequired } from '../../agents/agent-subscription';

/**
 * Like JwtAuthGuard but does not throw when no token is present.
 * Sets req.user if a valid token is supplied, otherwise leaves it undefined.
 * Useful for endpoints that work for both guests and authenticated users
 * (e.g. leaving a review, submitting a lead).
 */
@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  handleRequest(err: any, user: any, _info: unknown, context: ExecutionContext) {
    if (err || !user) return undefined;
    if (
      user.role === Role.AGENT &&
      !(user.agentAccessUntil && user.agentAccessUntil.getTime() > Date.now())
    ) {
      if (context.switchToHttp().getRequest().method === 'GET') return undefined;
      throw subscriptionRequired();
    }
    return user;
  }
}
