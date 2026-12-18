import { defineConfig } from 'vitest/config';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';

export default defineConfig(async () => {
  const migrations = await readD1Migrations('./migrations');
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.toml' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            EVENTS_TOKEN: 'token-de-teste',
            DASHBOARD_PASSWORD: 'senha-de-teste',
          },
        },
      }),
    ],
    test: {
      setupFiles: ['./test/apply-migrations.js'],
      coverage: {
        provider: 'istanbul',
        include: ['src/**/*.js'],
        reporter: ['text', 'json-summary', 'html'],
      },
    },
  };
});
