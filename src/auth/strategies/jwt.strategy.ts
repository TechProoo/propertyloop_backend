import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../../prisma/prisma.service';
import { Role } from '../../../generated/prisma/client';
import { agentAccessUntil, agentSubscriptionSelect } from '../../agents/agent-subscription';
import { membershipSelect, needsMembership } from '../../membership/membership';

export interface JwtPayload {
  sub: string; // user id
  email: string;
  role: Role;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.get<string>('JWT_ACCESS_SECRET'),
      issuer: 'propertyloop',
      audience: 'propertyloop-client',
    });
  }

  async validate(payload: JwtPayload) {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isActive: true,
        deletedAt: true,
        agentProfile: { select: agentSubscriptionSelect },
        ...membershipSelect,
      },
    });

    if (!user || !user.isActive || user.deletedAt) {
      throw new UnauthorizedException('Invalid or revoked session');
    }

    const { agentProfile, membership, staffProfile, ...sessionUser } = user;
    return {
      ...sessionUser,
      agentAccessUntil: agentAccessUntil(agentProfile),
      needsMembership: needsMembership({ role: user.role, staffProfile }),
      membershipUntil: membership?.paidUntil ?? null,
    };
  }
}
