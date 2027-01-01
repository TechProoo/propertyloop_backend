import { Module } from '@nestjs/common';
import { AgentsService } from './agents.service';
import { AgentsController } from './agents.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { PaymentsModule } from '../payments/payments.module';
import { MailModule } from '../mail/mail.module';
import { RenewalRemindersService } from './renewal-reminders.service';

@Module({
  imports: [PrismaModule, AuthModule, PaymentsModule, MailModule],
  controllers: [AgentsController],
  providers: [AgentsService, RenewalRemindersService],
  exports: [AgentsService],
})
export class AgentsModule {}
