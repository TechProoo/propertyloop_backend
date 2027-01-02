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
    const before = { ...process.env };
    beforeEach(() => {
      delete process.env.IOS_MIN_BUILD;
      delete process.env.ANDROID_MIN_BUILD;
    });
    afterAll(() => {
      process.env = before;
    });

    it('lets every build in when nothing is set', () => {
      expect(appController.getMinimumBuild()).toEqual({ ios: 0, android: 0 });
    });

    it('gives the build that was set for each phone', () => {
      process.env.IOS_MIN_BUILD = ' 18 ';
      expect(appController.getMinimumBuild()).toEqual({ ios: 18, android: 0 });
      process.env.ANDROID_MIN_BUILD = '14';
      expect(appController.getMinimumBuild()).toEqual({ ios: 18, android: 14 });
    });

    it.each(['', '1.0.5', '-3', 'off', '18b'])('stays off for %p', (value) => {
      process.env.IOS_MIN_BUILD = value;
      process.env.ANDROID_MIN_BUILD = value;
      expect(appController.getMinimumBuild()).toEqual({ ios: 0, android: 0 });
    });
  });
});
