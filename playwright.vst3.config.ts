import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/browser',
  testMatch: '**/vst3.spec.ts',
  outputDir: './test-results/vst3',
  use: { browserName: 'chromium', viewport: { width: 1130, height: 715 } },
});
