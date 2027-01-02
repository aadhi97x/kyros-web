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

  it('lets a staging copy run without payment keys, but not production', () => {
    expect(boot({ APP_ENV: 'staging' }).APP_ENV).toBe('staging');
    expect(() => boot({ APP_ENV: 'production' })).toThrow(/Razorpay/);
    // Forgetting APP_ENV must not relax anything.
    expect(() => boot({})).toThrow(/Razorpay/);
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
