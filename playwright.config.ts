import { defineConfig } from "@playwright/test";
const baseURL = `http://127.0.0.1:${process.env.DNT_LOCAL_PORT ?? "5173"}`;
export default defineConfig({
  testDir: "./test/browser",
  timeout: 45_000,
  workers: 1,
  use: {
    baseURL,
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
      : {},
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npm run dev",
    url: baseURL,
    reuseExistingServer: false,
    env: {
      DNT_LOCAL_DIRECTORY: ".local/browser-test",
      DNT_SYNTHETIC_VAULT: "true",
      DNT_SYNTHETIC_GITHUB:"true",
    },
  },
});
