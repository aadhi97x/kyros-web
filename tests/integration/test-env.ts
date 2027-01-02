/**
 * Environment for the integration suite.
 *
 * The suite wipes its database, so it never falls back to DATABASE_URL, and it
 * refuses any database whose name does not end in `_test`.
 */

const DEFAULT_URL = 'postgresql://kyros:kyros@localhost:5432/kyros_test?schema=public';

export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL || DEFAULT_URL;
  const name = new URL(url).pathname.slice(1);
  if (!name.endsWith('_test')) {
    throw new Error(
      `Refusing to run integration tests against "${name}": they delete everything. ` +
        'Point TEST_DATABASE_URL at a database whose name ends in "_test".',
    );
  }
  return url;
}

export function integrationEnv() {
  const url = testDatabaseUrl();
  return {
    NODE_ENV: 'test' as const,
    APP_ENV: 'test',
    DATABASE_URL: url,
    DIRECT_DATABASE_URL: url,
    // A throwaway value for tests only.
    JWT_SECRET: 'integration-tests-only-not-a-real-secret',
    OTP_DEV_MODE: 'true',
    PHONE_VERIFICATION: 'required',
    CONSENT_VERIFIER: 'mock',
  };
}
