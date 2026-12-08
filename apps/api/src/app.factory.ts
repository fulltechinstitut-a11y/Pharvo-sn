import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module';

/**
 * Crée l'application (serveur classique ou fonction Vercel).
 * Derrière le proxy de Vercel, l'adresse IP du client vient de l'en-tête X-Forwarded-For,
 * que Vercel réécrit lui-même : on ne lui fait confiance que dans ce cas.
 */
export async function createApp(): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ trustProxy: Boolean(process.env.VERCEL) }),
    { logger: ['error', 'warn', 'log'] },
  );
  app.setGlobalPrefix('api');
  return app;
}
