// Explicit opt-in only: the sync-errors fidelity shots on the clocked production build (sync-screens config).
import { defineConfig } from '@playwright/test';
import clocked from './sync-screens.playwright.config';
export default defineConfig({ ...clocked, testMatch: ['sync-errors.shots.spec.ts'], grep: undefined });
