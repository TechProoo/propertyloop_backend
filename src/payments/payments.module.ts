import { Module } from '@nestjs/common';
import { PaymentsService } from './payments.service';
import { PaymentsController } from './payments.controller';
import { PaystackService } from './paystack.service';
import { PrismaModule } from '../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { MailModule } from '../mail/mail.module';
import { StaffAlertsModule } from '../staff-alerts/staff-alerts.module';
import { MembershipController } from '../membership/membership.controller';
import { MembershipRemindersService } from '../membership/membership-reminders.service';
import { MembershipService } from '../membership/membership.service';

@Module({
  imports: [
    StaffAlertsModule,
    PrismaModule,
    AuthModule,
    NotificationsModule,
    MailModule,
  ],
  controllers: [PaymentsController, MembershipController],
  providers: [
    PaymentsService,
    PaystackService,
    MembershipService,
    MembershipRemindersService,
  ],
  exports: [PaymentsService, PaystackService],
})
export class PaymentsModule {}
