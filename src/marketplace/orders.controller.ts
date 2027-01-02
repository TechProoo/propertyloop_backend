import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { MarketplaceOrdersService } from './orders.service';
import { MarketplaceDisputesService } from './disputes.service';
import { MarketplaceReviewsService } from './reviews.service';
import {
  CreateMarketplaceOrderDto,
  QuoteMarketplaceOrderDto,
} from './dto/create-order.dto';
import { CreateReviewDto } from './dto/review.dto';
import { RaiseDisputeDto } from './dto/dispute.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../../generated/prisma/client';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import {
  CurrentUser,
  CurrentUserData,
} from '../auth/decorators/current-user.decorator';
import { AllowUnpaidMember } from '../membership/membership';

@AllowUnpaidMember()
@Controller('marketplace/orders')
export class MarketplaceOrdersController {
  constructor(
    private readonly service: MarketplaceOrdersService,
    private readonly disputes: MarketplaceDisputesService,
    private readonly reviews: MarketplaceReviewsService,
  ) {}

  // Guests and signed-in buyers can both check out. When signed in, the order
  // is linked to the account so it shows up under "my orders".
  @UseGuards(OptionalJwtAuthGuard)
  @Post()
  create(
    @Body() dto: CreateMarketplaceOrderDto,
    @Req() req: { user?: CurrentUserData },
  ) {
    return this.service.createAndInitialize(dto, req.user);
  }

  // Prices a cart without ordering: each store's delivery, any discount code.
  @Post('quote')
  @HttpCode(200)
  quote(@Body() dto: QuoteMarketplaceOrderDto) {
    return this.service.quote(dto);
  }

  // A buyer rates something from a delivered order. Same access as a dispute.
  @UseGuards(OptionalJwtAuthGuard)
  @Post(':orderNumber/reviews')
  review(
    @Param('orderNumber') orderNumber: string,
    @Body() dto: CreateReviewDto,
    @Req() req: { user?: CurrentUserData },
  ) {
    return this.reviews.create(orderNumber, dto, req.user);
  }

  // Public verify-on-return. The reference is unguessable, so a guest can
  // confirm their own order; a signed-in buyer can't read someone else's.
  @UseGuards(OptionalJwtAuthGuard)
  @Get('verify/:reference')
  verify(
    @Param('reference') reference: string,
    @Req() req: { user?: CurrentUserData },
  ) {
    return this.service.verifyAndGet(reference, req.user);
  }

  @UseGuards(JwtAuthGuard)
  @Get('mine')
  mine(
    @CurrentUser() user: CurrentUserData,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ) {
    return this.service.listForBuyer(
      user.id,
      Number(page) || 1,
      Number(limit) || 24,
    );
  }

  // Sales an agent brought in through their own store links.
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.AGENT)
  @Get('referred')
  referred(@CurrentUser() user: CurrentUserData) {
    return this.service.referredByAgent(user.id);
  }

  // A buyer opens a dispute on their paid order. Optional auth so a guest can
  // dispute an order they hold the number for; a signed-in buyer must own it.
  @UseGuards(OptionalJwtAuthGuard)
  @Post(':orderNumber/dispute')
  raiseDispute(
    @Param('orderNumber') orderNumber: string,
    @Body() dto: RaiseDisputeDto,
    @Req() req: { user?: CurrentUserData },
  ) {
    return this.disputes.raise(orderNumber, dto, req.user);
  }
}
