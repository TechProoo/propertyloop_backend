import { Injectable } from '@nestjs/common';

@Injectable()
export class AppService {
  getHello(): string {
    return 'Hello World!';
  }

  /**
   * Set IOS_MIN_BUILD or ANDROID_MIN_BUILD to stop older builds with the
   * "Please update" screen. Android builds before 13 don't have the screen. Anything but a plain whole number leaves it off, so a typing slip
   * can't lock people out.
   */
  getMinimumBuild(): { ios: number; android: number } {
    const read = (raw = '') =>
      /^\d{1,6}$/.test(raw.trim()) ? Number(raw) : 0;
    return {
      ios: read(process.env.IOS_MIN_BUILD),
      android: read(process.env.ANDROID_MIN_BUILD),
    };
  }
}
