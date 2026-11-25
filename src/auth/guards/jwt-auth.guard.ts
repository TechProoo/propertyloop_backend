import { ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { Role } from '../../../generated/prisma/client';
import {
  ALLOW_UNSUBSCRIBED_AGENT,
  subscriptionRequired,
} from '../../agents/agent-subscription';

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
    }>(err, user, info, context);
    if (
      session.role === Role.AGENT &&
      !(
        session.agentAccessUntil &&
        session.agentAccessUntil.getTime() > Date.now()
      ) &&
      !this.reflector.getAllAndOverride<boolean>(ALLOW_UNSUBSCRIBED_AGENT, [
        context.getHandler(),
        context.getClass(),
      ])
    ) {
      throw subscriptionRequired();
    }
    return session as TUser;
  }
}
