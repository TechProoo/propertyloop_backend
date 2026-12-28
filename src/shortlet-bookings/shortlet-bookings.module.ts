import { Module } from '@nestjs/common';
import { ShortletBookingsService } from './shortlet-bookings.service';
import { ShortletBookingsController } from './shortlet-bookings.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { StockAlertsModule } from '../stock-alerts/stock-alerts.module';
import { MailModule } from '../mail/mail.module';

@Module({
  imports: [
    PrismaModule,
    AuthModule,
    NotificationsModule,
    StockAlertsModule,
    MailModule,
  ],
  controllers: [ShortletBookingsController],
  providers: [ShortletBookingsService],
  exports: [ShortletBookingsService],
})
export class ShortletBookingsModule {}
