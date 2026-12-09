import { defineConfig } from '@playwright/test';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vesica-e2e-'));
export default defineConfig({
  testDir: 'test/e2e',
  timeout: 60000,
  use: { baseURL: 'http://127.0.0.1:3917', viewport: { width: 1280, height: 860 }, launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {} },
  webServer: {
    command: 'node --disable-warning=ExperimentalWarning server/index.js',
    url: 'http://127.0.0.1:3917/api/session',
    env: { PORT: '3917', DATA_DIR: dataDir, RESPECT_ROBOTS: '0' },
    reuseExistingServer: false,
  },
});
