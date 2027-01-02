import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { env, resetEnvCache } from '@/lib/env';

const original = process.env;
const HOSTED = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://localhost/kyros',
  JWT_SECRET: 'x'.repeat(48),
  OTP_DEV_MODE: 'false',
  CONSENT_VERIFIER: 'digilocker',
};

function boot(over: Record<string, string>) {
  process.env = { ...HOSTED, ...over } as NodeJS.ProcessEnv;
  resetEnvCache();
  return env();
}

describe('hosted environments', () => {
  beforeEach(resetEnvCache);
  afterEach(() => {
    process.env = original;
    resetEnvCache();
  });

  it('runs without payment keys, but not with only some of them', () => {
    expect(boot({ APP_ENV: 'production' }).APP_ENV).toBe('production');
    expect(() => boot({ RAZORPAY_KEY_ID: 'rzp_live_x' })).toThrow(/RAZORPAY/);
  });

  it('wants the whole SMS set-up or none of it', () => {
    expect(boot({ APP_ENV: 'staging', SMS_PROVIDER: '', SMS_API_KEY: '' }).SMS_PROVIDER).toBeUndefined();
    expect(() => boot({ APP_ENV: 'staging', SMS_PROVIDER: 'msg91', SMS_API_KEY: 'k' })).toThrow(/SMS_TEMPLATE_ID/);
  });

  it.each(['staging', 'production'])('never exposes codes or fakes consent on %s', (APP_ENV) => {
    expect(() => boot({ APP_ENV, OTP_DEV_MODE: 'true' })).toThrow(/OTP_DEV_MODE/);
    expect(() => boot({ APP_ENV, CONSENT_VERIFIER: 'mock' })).toThrow(/CONSENT_VERIFIER/);
  });
});
