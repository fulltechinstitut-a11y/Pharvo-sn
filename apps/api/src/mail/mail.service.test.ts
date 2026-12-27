import { afterEach, describe, expect, it, vi } from 'vitest';
import { backofficeLink, MailService, renderHtml } from './mail.service';

const mail = {
  to: 'awa@exemple.sn',
  subject: 'Essai',
  lines: ['Motif : <script>alert(1)</script>'],
  action: { label: 'Activer', url: 'https://x.test/#/activation?jeton=abc' },
};

describe('envoi d’e-mails', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  const configure = (provider: string, key = 'cle', from = 'PHARVO <acces@pharvo.test>') => {
    vi.stubEnv('EMAIL_PROVIDER', provider);
    vi.stubEnv('EMAIL_API_KEY', key);
    vi.stubEnv('EMAIL_FROM', from);
  };

  it('échappe le texte et met le jeton après le dièse', () => {
    expect(renderHtml(mail)).not.toContain('<script>');
    vi.stubEnv('BACKOFFICE_URL', 'https://bo.test/');
    expect(backofficeLink('activation', 'abc')).toBe('https://bo.test/#/activation?jeton=abc');
  });

  it('sans réglage complet, rien ne part et l’appelant le sait', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    configure('resend', '');
    const service = new MailService();
    expect(service.configured).toBe(false);
    expect(await service.send(mail)).toBe(false);
    expect(() => service.assertConfigured()).toThrow('pas encore configuré');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('le mode console est refusé en production', () => {
    configure('console');
    expect(new MailService().configured).toBe(true);
    vi.stubEnv('NODE_ENV', 'production');
    expect(new MailService().configured).toBe(false);
  });

  it.each([
    ['resend', 'https://api.resend.com/emails'],
    ['brevo', 'https://api.brevo.com/v3/smtp/email'],
  ])('envoie par %s et signale un refus ou une panne', async (provider, url) => {
    configure(provider);
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const service = new MailService();
    expect(await service.send(mail)).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(url, expect.objectContaining({ method: 'POST' }));
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 422 }));
    expect(await service.send(mail)).toBe(false);
    fetchMock.mockRejectedValueOnce(new Error('réseau'));
    expect(await service.send(mail)).toBe(false);
  });
});
