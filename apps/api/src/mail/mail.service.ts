import { Injectable, Logger } from '@nestjs/common';
import { EmailUnavailableError } from '../common/errors';

export interface Mail {
  to: string;
  subject: string;
  /** Paragraphes en texte simple : échappés à la mise en page. */
  lines: string[];
  action?: { label: string; url: string };
}

const TIMEOUT_MS = 10_000;

const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

export function renderText(mail: Mail): string {
  return [
    ...mail.lines,
    ...(mail.action ? [`${mail.action.label} : ${mail.action.url}`] : []),
    'L’équipe PHARVO',
  ].join('\n\n');
}

export function renderHtml(mail: Mail): string {
  const p = (s: string) => `<p style="margin:0 0 16px">${escapeHtml(s)}</p>`;
  const button = mail.action
    ? `<p style="margin:24px 0"><a href="${escapeHtml(mail.action.url)}" style="background:#0f766e;color:#ffffff;padding:12px 20px;border-radius:6px;text-decoration:none;font-weight:bold">${escapeHtml(mail.action.label)}</a></p><p style="margin:0 0 16px;font-size:12px;color:#64748b">Si le bouton ne marche pas, copiez cette adresse : ${escapeHtml(mail.action.url)}</p>`
    : '';
  return `<!doctype html><html lang="fr"><body style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#0f172a;max-width:560px;margin:0 auto;padding:24px">${mail.lines.map(p).join('')}${button}${p('L’équipe PHARVO')}</body></html>`;
}

/** Adresse du back-office dans les liens : réglage du serveur, jamais l'en-tête de la requête. */
export function backofficeLink(page: string, token: string): string {
  const base = (process.env.BACKOFFICE_URL ?? 'https://pharvo-backoffice.vercel.app').replace(
    /\/+$/,
    '',
  );
  // Après « # », le jeton n'est envoyé à aucun serveur et n'apparaît dans aucun journal d'accès.
  return `${base}/#/${page}?jeton=${token}`;
}

/**
 * Envoi d'e-mails par l'API d'un prestataire (ADR-0032) : EMAIL_PROVIDER (`resend` ou `brevo`),
 * EMAIL_API_KEY, EMAIL_FROM. `console` écrit le message dans le terminal, hors production
 * seulement. Sans réglage, rien n'est simulé : l'appelant sait que l'e-mail n'est pas parti.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger('Mail');

  get configured(): boolean {
    const { EMAIL_PROVIDER, EMAIL_API_KEY, EMAIL_FROM, NODE_ENV, VERCEL } = process.env;
    if (EMAIL_PROVIDER === 'console') return NODE_ENV !== 'production' && !VERCEL;
    return (
      (EMAIL_PROVIDER === 'resend' || EMAIL_PROVIDER === 'brevo') &&
      Boolean(EMAIL_API_KEY && EMAIL_FROM)
    );
  }

  assertConfigured(): void {
    if (!this.configured) {
      throw new EmailUnavailableError('L’envoi d’e-mails n’est pas encore configuré');
    }
  }

  /** Vrai si le prestataire a accepté le message. Ne lève jamais d'erreur. */
  async send(mail: Mail): Promise<boolean> {
    if (!this.configured) return false;
    const { EMAIL_PROVIDER, EMAIL_API_KEY = '', EMAIL_FROM = '' } = process.env;
    if (EMAIL_PROVIDER === 'console') {
      this.logger.log(`À ${mail.to} — ${mail.subject}\n${renderText(mail)}`);
      return true;
    }
    const text = renderText(mail);
    const html = renderHtml(mail);
    const from = /^\s*(.*?)\s*<([^<>]+)>\s*$/.exec(EMAIL_FROM);
    const request: { url: string; auth: Record<string, string>; body: unknown } =
      EMAIL_PROVIDER === 'resend'
        ? {
            url: 'https://api.resend.com/emails',
            auth: { authorization: `Bearer ${EMAIL_API_KEY}` },
            body: { from: EMAIL_FROM, to: [mail.to], subject: mail.subject, text, html },
          }
        : {
            url: 'https://api.brevo.com/v3/smtp/email',
            auth: { 'api-key': EMAIL_API_KEY },
            body: {
              sender: { name: from?.[1] || 'PHARVO', email: from?.[2] ?? EMAIL_FROM },
              to: [{ email: mail.to }],
              subject: mail.subject,
              textContent: text,
              htmlContent: html,
            },
          };
    try {
      const res = await fetch(request.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...request.auth },
        body: JSON.stringify(request.body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      // Ni le destinataire ni le lien dans les journaux du serveur.
      if (!res.ok) this.logger.error(`Envoi refusé par ${EMAIL_PROVIDER} (${res.status})`);
      return res.ok;
    } catch (err) {
      this.logger.error(`Envoi impossible : ${err instanceof Error ? err.name : 'erreur'}`);
      return false;
    }
  }
}
