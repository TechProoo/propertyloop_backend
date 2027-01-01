import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { buttonEmailHtml } from '../mail/button-email';
import { MailService } from '../mail/mail.service';
import { escapeHtml } from '../mail/plain-email';
import { PrismaService } from '../prisma/prisma.service';
import {
  SubscriptionStatus,
  SubscriptionTier,
} from '../../generated/prisma/client';
import {
  AGENT_MONTHLY_AMOUNT_KOBO,
  canPayAhead,
  RENEWAL_WINDOW_MS,
} from './agent-subscription';

const EVERY_HOUR = 60 * 60 * 1000;
/** Resend allows a couple of emails a second. */
const GAP_MS = 600;

/**
 * Emails agents whose paid month is about to end and won't renew by itself.
 * Only bank transfer is taken now, so without this they just lose access.
 */
@Injectable()
export class RenewalRemindersService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(RenewalRemindersService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap() {
    // Developer machines use the live database, so only the deployed server
    // (Railway sets this) may write to agents.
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
      const ending = await this.prisma.agentProfile.findMany({
        where: {
          subscriptionTier: SubscriptionTier.MONTHLY,
          subscriptionStatus: {
            in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.CANCELLED],
          },
          subscriptionRenewsAt: {
            gt: now,
            lte: new Date(now.getTime() + RENEWAL_WINDOW_MS),
          },
          user: { isActive: true },
        },
        select: {
          id: true,
          subscriptionTier: true,
          subscriptionStatus: true,
          subscriptionRenewsAt: true,
          paystackSubscriptionCode: true,
          renewalReminderFor: true,
          user: { select: { email: true, name: true } },
        },
      });
      for (const agent of ending) {
        const endsAt = agent.subscriptionRenewsAt!;
        if (
          !canPayAhead(agent, now.getTime()) ||
          agent.renewalReminderFor?.getTime() === endsAt.getTime()
        )
          continue;
        if (await this.remind(agent.id, endsAt, agent.user)) sent++;
        await new Promise((resolve) => setTimeout(resolve, GAP_MS));
      }
    } catch (error) {
      this.logger.error(`Renewal reminders failed: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
    if (sent) this.logger.log(`Sent ${sent} renewal reminder(s)`);
    return sent;
  }

  private async remind(
    id: string,
    endsAt: Date,
    user: { email: string; name: string },
  ): Promise<boolean> {
    // Claim it first: two servers overlap during a deploy, and only one of
    // them may send.
    const { count } = await this.prisma.agentProfile.updateMany({
      where: {
        id,
        subscriptionRenewsAt: endsAt,
        OR: [
          { renewalReminderFor: null },
          { renewalReminderFor: { not: endsAt } },
        ],
      },
      data: { renewalReminderFor: endsAt },
    });
    if (!count) return false;

    try {
      const { error } = await this.mail.sendEmail(this.email(endsAt, user));
      if (error) throw new Error(error.message);
      return true;
    } catch (error) {
      this.logger.error(
        `Reminder for agent ${id} failed: ${(error as Error).message}`,
      );
      // Let the next hour try again.
      await this.prisma.agentProfile.updateMany({
        where: { id, renewalReminderFor: endsAt },
        data: { renewalReminderFor: null },
      });
      return false;
    }
  }

  private email(endsAt: Date, user: { email: string; name: string }) {
    const site =
      this.config.get<string>('FRONTEND_URL') || 'https://propertyloop.ng';
    // Login sends people who are already signed in straight on.
    const link = `${site}/login?redirect=/agent-dashboard/subscription`;
    const date = endsAt.toLocaleDateString('en-NG', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      timeZone: 'Africa/Lagos',
    });
    const amount = (AGENT_MONTHLY_AMOUNT_KOBO / 100).toLocaleString('en-NG');
    const body = `Your agent plan ends on ${date}. It won’t renew by itself. To keep your dashboard open, pay ₦${amount} by bank transfer for another month.`;
    const early =
      'You can pay now without losing any days. Your new month starts when this one ends.';
    return {
      to: user.email,
      subject: `Your PropertyLoop agent plan ends on ${date}`,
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
