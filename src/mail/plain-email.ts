import { Logger } from '@nestjs/common';
import { MailService } from './mail.service';

const logger = new Logger('PlainEmail');

export const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ]!,
  );

/**
 * A short email, one paragraph per line. Best effort: whatever it reports has
 * already been saved, so a mail failure must not undo it.
 */
export function sendPlainEmail(
  mail: MailService,
  to: string | null | undefined,
  subject: string,
  lines: string[],
) {
  if (!to) return;
  void Promise.resolve()
    .then(() =>
      mail.sendEmail({
        to,
        subject,
        text: lines.join('\n\n'),
        html: lines.map((l) => `<p>${escapeHtml(l)}</p>`).join(''),
      }),
    )
    .catch((err: unknown) =>
      logger.warn(`Email not sent: ${(err as Error).message}`),
    );
}
