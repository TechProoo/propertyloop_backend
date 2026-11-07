/**
 * Announce the app update to active customer accounts.
 * Defaults to a read-only preview. Sending requires --send and --channels.
 *
 * npx ts-node scripts/send-app-update.ts
 * npx ts-node scripts/send-app-update.ts --send --channels=both
 * npx ts-node scripts/send-app-update.ts --send --channels=email
 * npx ts-node scripts/send-app-update.ts --send --channels=in-app
 *
 * Deterministic notification IDs and a local email journal prevent duplicate
 * deliveries on reruns. Resend idempotency covers interrupted email requests.
 */
import 'dotenv/config';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { Resend } from 'resend';
import { PrismaClient, Role } from '../generated/prisma/client';
import { shell } from '../src/stock-alerts/stock-email';

export const CAMPAIGN = 'app-update-1.0.4-2026-11-06';
export const TITLE = 'PropertyLoop App Update Available!';
export const BODY =
  'We’ve made improvements to your PropertyLoop experience. Kindly update to the latest version to enjoy the latest features and enhancements.\n' +
  'Thank you for being part of PropertyLoop!';
const APP_STORE = 'https://apps.apple.com/app/id6790199019';
const PLAY_STORE =
  'https://play.google.com/store/apps/details?id=ng.propertyloop.app';
const OUTPUT = path.resolve(__dirname, '../.temp', CAMPAIGN);
const JOURNAL = path.join(OUTPUT, 'delivery.json');
const LOCK = path.join(OUTPUT, 'send.lock');
const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex');
export const notificationId = (userId: string) =>
  `app_update_${hash(`${CAMPAIGN}:${userId}`).slice(0, 40)}`;
export const emailKey = (email: string) =>
  hash(`${CAMPAIGN}:${email.trim().toLowerCase()}`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function replaceJournalFile(source: string, target: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.promises.rename(source, target);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '') || attempt >= 9) {
        throw error;
      }
      // Windows scanners can briefly hold the previous journal open.
      await sleep(Math.min(100 * (attempt + 1), 500));
    }
  }
}

type EmailAttempt = {
  status: 'sending' | 'accepted' | 'failed';
  startedAt: string;
  providerId?: string;
  error?: string;
};
type Journal = {
  campaign: string;
  messageHash: string;
  emails: Record<string, EmailAttempt>;
};

async function main() {
  const args = process.argv.slice(2);
  const send = args.includes('--send');
  const channels = args.find((arg) => arg.startsWith('--channels='))?.slice(11);
  if (send && !['both', 'email', 'in-app'].includes(channels ?? '')) {
    throw new Error('Choose --channels=both, email, or in-app when sending');
  }
  const inApp = channels !== 'email';
  const email = channels !== 'in-app';
  if (
    send &&
    email &&
    (!process.env.RESEND_API_KEY || !process.env.MAIL_FROM)
  ) {
    throw new Error('Email credentials and sender must be configured');
  }
  const connectionString = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!connectionString)
    throw new Error('Database connection is not configured');
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString, max: 1 }),
  });
  let lockHandle: number | undefined;
  try {
    const recipients = await prisma.user.findMany({
      where: {
        isActive: true,
        deletedAt: null,
        deactivatedAt: null,
        role: { in: [Role.AGENT, Role.VENDOR, Role.BUYER] },
      },
      select: {
        id: true,
        email: true,
        role: true,
        settings: { select: { notifEmail: true } },
      },
      orderBy: { id: 'asc' },
    });
    const emails = new Map<string, (typeof recipients)[number]>();
    for (const recipient of recipients) {
      if (recipient.settings?.notifEmail === false) continue;
      const normalized = recipient.email.trim().toLowerCase();
      if (normalized) emails.set(normalized, recipient);
    }
    const existing = await prisma.notification.count({
      where: {
        type: 'APP_UPDATE',
        data: { path: ['campaignId'], equals: CAMPAIGN },
      },
    });
    console.log(
      JSON.stringify(
        {
          mode: send ? 'send' : 'preview',
          channels: channels || 'both',
          title: TITLE,
          body: BODY,
          activeAccounts: recipients.length,
          eligibleEmailAddresses: emails.size,
          emailDisabled: recipients.filter(
            (u) => u.settings?.notifEmail === false,
          ).length,
          existingCampaignNotifications: existing,
        },
        null,
        2,
      ),
    );
    if (!send) return;

    fs.mkdirSync(OUTPUT, { recursive: true });
    lockHandle = fs.openSync(LOCK, 'wx');
    fs.writeFileSync(lockHandle, String(process.pid));
    const messageHash = hash(`${TITLE}\n${BODY}`);
    const temporary = JOURNAL + '.tmp';
    if (fs.existsSync(temporary)) {
      const pending: Journal = JSON.parse(fs.readFileSync(temporary, 'utf8'));
      const previous: Journal | undefined = fs.existsSync(JOURNAL)
        ? JSON.parse(fs.readFileSync(JOURNAL, 'utf8'))
        : undefined;
      if (
        pending.campaign !== CAMPAIGN ||
        pending.messageHash !== messageHash
      ) {
        throw new Error('Pending journal belongs to a different message');
      }
      for (const [key, value] of Object.entries(previous?.emails ?? {})) {
        if (
          value.status === 'accepted' &&
          (pending.emails[key]?.status !== 'accepted' ||
            pending.emails[key]?.providerId !== value.providerId)
        ) {
          throw new Error('Pending journal would discard a confirmed delivery');
        }
      }
      await replaceJournalFile(temporary, JOURNAL);
    }
    const journal: Journal = fs.existsSync(JOURNAL)
      ? JSON.parse(fs.readFileSync(JOURNAL, 'utf8'))
      : { campaign: CAMPAIGN, messageHash, emails: {} };
    if (journal.campaign !== CAMPAIGN || journal.messageHash !== messageHash) {
      throw new Error('Delivery journal belongs to a different message');
    }
    const save = async () => {
      fs.writeFileSync(temporary, JSON.stringify(journal, null, 2));
      await replaceJournalFile(temporary, JOURNAL);
    };
    let notificationsCreated = 0;
    if (inApp) {
      for (let offset = 0; offset < recipients.length; offset += 100) {
        const result = await prisma.notification.createMany({
          data: recipients.slice(offset, offset + 100).map((recipient) => ({
            id: notificationId(recipient.id),
            userId: recipient.id,
            type: 'APP_UPDATE',
            title: TITLE,
            body: BODY,
            data: {
              campaignId: CAMPAIGN,
              appStoreUrl: APP_STORE,
              playStoreUrl: PLAY_STORE,
            },
          })),
          skipDuplicates: true,
        });
        notificationsCreated += result.count;
      }
      console.log(`Created ${notificationsCreated} in-app notifications.`);
    }
    let accepted = 0;
    let failed = 0;
    let previouslyAccepted = 0;
    if (email) {
      const resend = new Resend(process.env.RESEND_API_KEY);
      const html = shell(
        TITLE,
        `
        <div class="greeting">${TITLE}</div>
        <p class="body-text">${BODY.split('\n')[0]}</p>
        <p class="body-text">${BODY.split('\n')[1]}</p>
        <p><a class="btn" href="${APP_STORE}">App Store</a>
        <a class="btn-secondary" href="${PLAY_STORE}">Google Play</a></p>
      `,
      );
      fs.writeFileSync(path.join(OUTPUT, 'preview.html'), html);
      for (const [address] of emails) {
        const key = emailKey(address);
        const previous = journal.emails[key];
        if (previous?.status === 'accepted') {
          previouslyAccepted++;
          continue;
        }
        if (
          previous?.status === 'sending' &&
          Date.now() - Date.parse(previous.startedAt) > 23 * 60 * 60 * 1000
        ) {
          throw new Error(
            'An interrupted email needs provider reconciliation before resending',
          );
        }
        journal.emails[key] = {
          status: 'sending',
          startedAt: new Date().toISOString(),
        };
        await save();
        try {
          const response = await resend.emails.send(
            {
              from: process.env.MAIL_FROM!,
              to: address,
              subject: TITLE,
              text: `${TITLE}\n\n${BODY}\n\nApp Store: ${APP_STORE}\nGoogle Play: ${PLAY_STORE}`,
              html,
            },
            { idempotencyKey: `${CAMPAIGN}/${key}` },
          );
          if (response.error) throw new Error(response.error.name);
          if (!response.data?.id)
            throw new Error('Missing provider acceptance ID');
          journal.emails[key].status = 'accepted';
          journal.emails[key].providerId = response.data.id;
          accepted++;
        } catch (error) {
          // A network error may follow provider acceptance. Keep it pending
          // so a retry uses the same idempotency key instead of duplicating it.
          const reason =
            error instanceof Error ? error.message : 'Unknown failure';
          journal.emails[key].error = reason;
          failed++;
        }
        await save();
        if ((accepted + failed) % 25 === 0) {
          console.log(
            `Email progress: ${accepted} accepted, ${failed} failed, ${previouslyAccepted} already accepted.`,
          );
        }
        await sleep(650);
      }
    }
    const storedNotifications = inApp
      ? await prisma.notification.count({
          where: {
            type: 'APP_UPDATE',
            data: { path: ['campaignId'], equals: CAMPAIGN },
          },
        })
      : undefined;
    const summary = {
      campaign: CAMPAIGN,
      channels,
      activeAccounts: recipients.length,
      notificationsCreated,
      storedNotifications,
      emailAccepted: accepted,
      emailPreviouslyAccepted: previouslyAccepted,
      emailFailed: failed,
      completedAt: new Date().toISOString(),
    };
    fs.writeFileSync(
      path.join(OUTPUT, 'summary.json'),
      JSON.stringify(summary, null, 2),
    );
    console.log(JSON.stringify(summary, null, 2));
    if (failed) process.exitCode = 1;
  } finally {
    if (lockHandle !== undefined) {
      fs.closeSync(lockHandle);
      fs.unlinkSync(LOCK);
    }
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : 'Broadcast failed');
    process.exitCode = 1;
  });
}
