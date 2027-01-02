import { Controller, Get, Header } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { AppService } from './app.service';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  /** The oldest iPhone and Android builds that may still be used. 0 means every build. */
  @SkipThrottle()
  @Get('app/minimum-build')
  @Header('Cache-Control', 'no-store')
  getMinimumBuild(): { ios: number; android: number } {
    return this.appService.getMinimumBuild();
  }
}
