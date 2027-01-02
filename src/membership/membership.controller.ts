import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { AllowUnsubscribedAgent } from '../agents/agent-subscription';
import {
  CurrentUser,
  type CurrentUserData,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { MembershipService } from './membership.service';

@UseGuards(JwtAuthGuard)
@AllowUnsubscribedAgent()
@Controller('membership')
export class MembershipController {
  constructor(private readonly membership: MembershipService) {}

  @Get()
  get(@CurrentUser() user: CurrentUserData) {
    return this.membership.get(user.id);
  }

  @Post('checkout')
  checkout(
    @CurrentUser() user: CurrentUserData,
    @Body() body: { mobile?: boolean },
  ) {
    return this.membership.checkout(user.id, body?.mobile === true);
  }

  @Get('verify/:reference')
  verify(
    @CurrentUser() user: CurrentUserData,
    @Param('reference') reference: string,
  ) {
    return this.membership.verify(user.id, reference);
  }
}
