import { Injectable } from '@nestjs/common';

@Injectable()
export class AppService {
  getHello(): string {
    return 'Hello World!';
  }

  /**
   * Set IOS_MIN_BUILD to stop older iPhone builds with the "Please update"
   * screen. Anything but a plain whole number leaves it off, so a typing slip
   * can't lock people out.
   */
  getMinimumBuild(): { ios: number } {
    const raw = process.env.IOS_MIN_BUILD?.trim() ?? '';
    return { ios: /^\d{1,6}$/.test(raw) ? Number(raw) : 0 };
  }
}
