import type { IncomingMessage, ServerResponse } from 'node:http';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createApp } from './app.factory';

/**
 * Point d'entrée « fonction » (Vercel). L'application est créée une seule fois par instance,
 * puis chaque requête est confiée au serveur Fastify déjà prêt.
 */
let ready: Promise<NestFastifyApplication> | null = null;

async function getApp(): Promise<NestFastifyApplication> {
  ready ??= (async () => {
    const app = await createApp();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    return app;
  })().catch((err: unknown) => {
    ready = null; // nouvelle tentative à la requête suivante
    throw err;
  });
  return ready;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const app = await getApp();
  app.getHttpAdapter().getInstance().server.emit('request', req, res);
}
