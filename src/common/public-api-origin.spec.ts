import { ConfigService } from '@nestjs/config';
import { MediaUrlService } from '../media/media-url.service';
import { PaystackService } from '../payments/paystack.service';
import { B2Service } from '../storage/b2.service';
import { publicApiOrigin } from './public-api-origin';

describe('restored production backend links', () => {
  const config = new ConfigService({
    PUBLIC_API_URL: 'https://propertyloop-backend.up.railway.app/api/',
    WATERMARK_ENABLED: 'true',
    PAYSTACK_SECRET_KEY: 'test-key',
  });
  const origin = 'https://propertyloopbackend-production.up.railway.app';

  it('serves property photos through the restored media endpoint with a stale deployment setting', () => {
    const storage = {
      getPublicBaseUrl: () => 'https://images.example.com',
    } as unknown as B2Service;
    const media = new MediaUrlService(config, storage);
    expect(media.rewrite('https://images.example.com/listings/home.jpg')).toBe(
      `${origin}/api/media/img?key=listings%2Fhome.jpg&v=2`,
    );
  });

  it('returns mobile payments through the restored backend and preserves the app deep link', () => {
    const payments = new PaystackService(config);
    const deepLink = 'propertyloopmobile://payment-callback?reference=test';
    const callback = new URL(payments.buildMobileReturnUrl(deepLink));
    expect(callback.origin).toBe(origin);
    expect(callback.pathname).toBe('/api/payments/mobile-return');
    expect(callback.searchParams.get('to')).toBe(deepLink);
  });

  it.each([
    ['http://localhost:3000/api/', 'http://localhost:3000'],
    ['https://api.propertyloop.ng/api', 'https://api.propertyloop.ng'],
    [undefined, ''],
  ])('preserves custom and local configuration: %s', (configured, expected) => {
    expect(publicApiOrigin(configured)).toBe(expected);
  });
});
