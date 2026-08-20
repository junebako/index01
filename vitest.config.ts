import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers'
import { defineConfig } from 'vitest/config'

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(here, 'migrations'))

  return {
    test: {
      setupFiles: ['./test/setup.ts'],
    },
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            WEBHOOK_TOKEN: 'test-token',
            DASHBOARD_USER: 'admin',
            DASHBOARD_PASSWORD: 'test-password',
            SLACK_WEBHOOK_URL: 'https://hooks.slack.example/services/test',
            PUBLIC_BASE_URL: 'https://index01.test',
          },
        },
      }),
    ],
  }
})
