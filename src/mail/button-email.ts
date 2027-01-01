/** A short email with one button. Escape anything a person typed first. */
export function buttonEmailHtml({
  title,
  body,
  button,
  link,
}: {
  title: string;
  body: string;
  button: string;
  link: string;
}): string {
  return `
    <!DOCTYPE html>
    <html>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif; background:#f4f4f5; margin:0; padding:40px 16px;">
        <div style="max-width:560px; margin:0 auto; background:#ffffff; border:1px solid #e5e7eb; border-radius:8px; overflow:hidden;">
          <div style="background:#0f1f14; padding:28px 40px;">
            <div style="color:#ffffff; font-size:18px; font-weight:600;">PropertyLoop</div>
          </div>
          <div style="height:3px; background:#2f9e61;"></div>
          <div style="padding:40px;">
            <h1 style="font-size:20px; color:#111827; margin:0 0 16px;">${title}</h1>
            <p style="font-size:15px; color:#4b5563; line-height:1.7; margin:0 0 24px;">
              ${body}
            </p>
            <div style="text-align:center; margin:0 0 24px;">
              <a href="${link}" style="display:inline-block; background:#2f9e61; color:#ffffff; padding:14px 32px; border-radius:999px; text-decoration:none; font-weight:600; font-size:14px;">
                ${button}
              </a>
            </div>
            <p style="font-size:13px; color:#9ca3af; line-height:1.6; margin:0;">
              Or copy and paste this link into your browser:<br>
              <span style="color:#6b7280; word-break:break-all;">${link}</span>
            </p>
          </div>
          <div style="background:#f9fafb; padding:20px 40px; text-align:center; border-top:1px solid #e5e7eb;">
            <div style="font-size:11px; color:#9ca3af;">&copy; ${new Date().getFullYear()} PropertyLoop. All rights reserved.</div>
          </div>
        </div>
      </body>
    </html>
  `;
}
