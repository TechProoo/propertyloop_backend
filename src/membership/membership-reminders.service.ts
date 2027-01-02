import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Role } from '../../generated/prisma/client';
import { buttonEmailHtml } from '../mail/button-email';
import { MailService } from '../mail/mail.service';
import { escapeHtml } from '../mail/plain-email';
import { PrismaService } from '../prisma/prisma.service';
import {
  MEMBERSHIP_AMOUNT_KOBO,
  MEMBERSHIP_WINDOW_MS,
  membershipSelect,
  needsMembership,
} from './membership';

const EVERY_HOUR = 60 * 60 * 1000;
/** Resend allows a couple of emails a second. */
const GAP_MS = 600;

/** Emails buyers and sellers whose paid month is about to end. */
@Injectable()
export class MembershipRemindersService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(MembershipRemindersService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap() {
    // Developer machines use the live database, so only the deployed server
    // (Railway sets this) may write to people.
    if (!this.config.get<string>('RAILWAY_ENVIRONMENT_NAME')) return;
    this.timer = setInterval(() => void this.run(), EVERY_HOUR);
    this.timer.unref();
    void this.run();
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  async run(now = new Date()): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let sent = 0;
    try {
      const ending = await this.prisma.membership.findMany({
        where: {
          paidUntil: {
            gt: now,
            lte: new Date(now.getTime() + MEMBERSHIP_WINDOW_MS),
          },
          user: { isActive: true },
        },
        select: {
          userId: true,
          paidUntil: true,
          reminderFor: true,
          user: {
            select: {
              email: true,
              name: true,
              role: true,
              staffProfile: membershipSelect.staffProfile,
            },
          },
        },
      });
      for (const { userId, paidUntil, reminderFor, user } of ending) {
        const endsAt = paidUntil!;
        if (
          !needsMembership(user) ||
          reminderFor?.getTime() === endsAt.getTime()
        )
          continue;
        if (await this.remind(userId, endsAt, user)) sent++;
        await new Promise((resolve) => setTimeout(resolve, GAP_MS));
      }
    } catch (error) {
      this.logger.error(`Plan reminders failed: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
    if (sent) this.logger.log(`Sent ${sent} plan reminder(s)`);
    return sent;
  }

  private async remind(
    userId: string,
    endsAt: Date,
    user: { email: string; name: string; role: Role },
  ): Promise<boolean> {
    // Claim it first: two servers overlap during a deploy, and only one of
    // them may send.
    const { count } = await this.prisma.membership.updateMany({
      where: {
        userId,
        paidUntil: endsAt,
        OR: [{ reminderFor: null }, { reminderFor: { not: endsAt } }],
      },
      data: { reminderFor: endsAt },
    });
    if (!count) return false;

    try {
      const { error } = await this.mail.sendEmail(this.email(endsAt, user));
      if (error) throw new Error(error.message);
      return true;
    } catch (error) {
      this.logger.error(
        `Reminder for ${userId} failed: ${(error as Error).message}`,
      );
      // Let the next hour try again.
      await this.prisma.membership.updateMany({
        where: { userId, reminderFor: endsAt },
        data: { reminderFor: null },
      });
      return false;
    }
  }

  private email(
    endsAt: Date,
    user: { email: string; name: string; role: Role },
  ) {
    const site =
      this.config.get<string>('FRONTEND_URL') || 'https://propertyloop.ng';
    // Login sends people who are already signed in straight on.
    const link = `${site}/login?redirect=/membership`;
    const date = endsAt.toLocaleDateString('en-NG', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      timeZone: 'Africa/Lagos',
    });
    const amount = (MEMBERSHIP_AMOUNT_KOBO / 100).toLocaleString('en-NG');
    const keep =
      user.role === Role.VENDOR
        ? 'keep managing your store'
        : 'keep using your account';
    const body = `Your monthly plan ends on ${date}. It won’t renew by itself. To ${keep}, pay ₦${amount} by bank transfer for another month.`;
    const early =
      'You can pay now without losing any days. Your new month starts when this one ends.';
    return {
      to: user.email,
      subject: `Your PropertyLoop plan ends on ${date}`,
      text: `Hi ${user.name},\n\n${body}\n\n${early}\n\nPay here: ${link}`,
      html: buttonEmailHtml({
        title: `Your plan ends soon, ${escapeHtml(user.name)}`,
        body: `${body}<br><br>${early}`,
        button: 'Pay for next month',
        link,
      }),
    };
  }
}
