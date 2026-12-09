import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// SWC émet les métadonnées de décorateurs nécessaires à l'injection de dépendances NestJS.
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // Clé de test uniquement (jamais utilisée hors des tests).
    env: { MFA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') },
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
