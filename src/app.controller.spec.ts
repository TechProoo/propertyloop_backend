import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller';
import { AppService } from './app.service';

describe('AppController', () => {
  let appController: AppController;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [AppService],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  describe('root', () => {
    it('should return "Hello World!"', () => {
      expect(appController.getHello()).toBe('Hello World!');
    });
  });

  describe('minimum build', () => {
    const before = process.env.IOS_MIN_BUILD;
    afterEach(() => {
      if (before === undefined) delete process.env.IOS_MIN_BUILD;
      else process.env.IOS_MIN_BUILD = before;
    });

    it('lets every build in when nothing is set', () => {
      delete process.env.IOS_MIN_BUILD;
      expect(appController.getMinimumBuild()).toEqual({ ios: 0 });
    });

    it('gives the build that was set', () => {
      process.env.IOS_MIN_BUILD = ' 18 ';
      expect(appController.getMinimumBuild()).toEqual({ ios: 18 });
    });

    it.each(['', '1.0.5', '-3', 'off', '18b'])('stays off for %p', (value) => {
      process.env.IOS_MIN_BUILD = value;
      expect(appController.getMinimumBuild()).toEqual({ ios: 0 });
    });
  });
});
