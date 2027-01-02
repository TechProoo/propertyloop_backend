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

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  handleRequest<TUser>(
    err: unknown,
    user: unknown,
    info: unknown,
    context: ExecutionContext,
  ): TUser {
    const session = super.handleRequest<{
      role: Role;
      agentAccessUntil: Date | null;
      needsMembership?: boolean;
      membershipUntil?: Date | null;
    }>(err, user, info, context);
    // Account, settings and payment pages stay open to people who haven't paid.
    const openToUnpaid = this.reflector.getAllAndOverride<boolean>(
      ALLOW_UNSUBSCRIBED_AGENT,
      [context.getHandler(), context.getClass()],
    );
    if (
      session.role === Role.AGENT &&
      !(
        session.agentAccessUntil &&
        session.agentAccessUntil.getTime() > Date.now()
      ) &&
      !openToUnpaid
    ) {
      throw subscriptionRequired();
    }
    if (
      !openToUnpaid &&
      !this.reflector.getAllAndOverride<boolean>(ALLOW_UNPAID_MEMBER, [
        context.getHandler(),
        context.getClass(),
      ]) &&
      isUnpaidMember(session, context.switchToHttp().getRequest())
    ) {
      throw membershipRequired();
    }
    return session as TUser;
  }
}
