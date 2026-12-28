import { Module } from '@nestjs/common';
import { RentalApplicationsService } from './rental-applications.service';
import { RentalApplicationsController } from './rental-applications.controller';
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
  controllers: [RentalApplicationsController],
  providers: [RentalApplicationsService],
  exports: [RentalApplicationsService],
})
export class RentalApplicationsModule {}
