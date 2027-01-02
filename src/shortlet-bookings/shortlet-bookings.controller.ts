import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { ShortletBookingsService } from './shortlet-bookings.service';
import { CreateShortletBookingDto } from './dto/create-shortlet-booking.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import {
  CurrentUser,
  CurrentUserData,
} from '../auth/decorators/current-user.decorator';
import { AllowUnpaidMember } from '../membership/membership';

@Controller('shortlet-bookings')
export class ShortletBookingsController {
  constructor(private readonly service: ShortletBookingsService) {}

  @UseGuards(OptionalJwtAuthGuard)
  @Post()
  create(@Body() dto: CreateShortletBookingDto, @Req() req: Request) {
    const user = req.user as CurrentUserData | undefined;
    return this.service.create(dto, user?.id);
  }

  @UseGuards(JwtAuthGuard)
  @AllowUnpaidMember()
  @Get()
  list(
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

  /** Which nights are gone. Public, and says nothing about who booked them. */
  @Get('taken/:listingId')
  taken(@Param('listingId') listingId: string) {
    return this.service.takenDates(listingId);
  }

  // ─── Host ────────────────────────────────────────────────────────────────
  // Not limited to agents: PropertyLoop's own stock is filed by staff.

  @UseGuards(JwtAuthGuard)
  @Get('host')
  listForHost(
    @CurrentUser() user: CurrentUserData,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ) {
    return this.service.listForHost(
      user.id,
      Number(page) || 1,
      Number(limit) || 50,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/accept')
  accept(@CurrentUser() user: CurrentUserData, @Param('id') id: string) {
    return this.service.accept(id, user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/decline')
  decline(@CurrentUser() user: CurrentUserData, @Param('id') id: string) {
    return this.service.decline(id, user.id);
  }

  // ─── Guest ───────────────────────────────────────────────────────────────

  @UseGuards(JwtAuthGuard)
  @AllowUnpaidMember()
  @Get(':id')
  getById(@CurrentUser() user: CurrentUserData, @Param('id') id: string) {
    return this.service.getById(id, user.id);
  }

  @UseGuards(JwtAuthGuard)
  @AllowUnpaidMember()
  @Post(':id/cancel')
  cancel(@CurrentUser() user: CurrentUserData, @Param('id') id: string) {
    return this.service.cancel(id, user.id);
  }
}
