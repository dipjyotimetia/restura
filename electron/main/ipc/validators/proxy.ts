import { protocolSecretValueSchema } from '@shared/protocol/secret-value-schema';
import { proxyTypeSchema } from '@shared/schemas/app';
import { PROXY_AUTH_SCHEMES } from '@shared/types/security';
import { z } from 'zod';

const proxyAuthSchemeSchema = z.enum(PROXY_AUTH_SCHEMES);
/** A request's own proxy. An automatic one exists only in the Settings policy below. */
export const ProxyConfigSchema = z.object({
  enabled: z.boolean(),
  type: z.enum(['http', 'https', 'socks4', 'socks5'], {
    error: ({ input }) =>
      input === 'pac' || input === 'system'
        ? 'an automatic proxy is a Settings option, not a request option'
        : undefined,
  }),
  host: z.string(),
  port: z.number().int().positive(),
  auth: z
    .object({
      username: z.string(),
      // SecretValue (ADR-0007): plain / inline string or a handle resolved main-side.
      password: protocolSecretValueSchema,
      scheme: proxyAuthSchemeSchema.optional(),
    })
    .optional(),
  bypassList: z.array(z.string().max(253)).max(100).optional(), // checked on every redirect hop
});

/** The Settings proxy. */
export const ExecutionProxySchema = z
  .object({
    enabled: z.boolean(),
    type: proxyTypeSchema,
    pacUrl: z.string().max(2048).optional(),
    host: z.string().max(253),
    port: z.number().int().min(1).max(65535),
    bypassList: z.array(z.string().min(1).max(253)).max(100),
    auth: z
      .object({
        username: z.string().max(256),
        password: protocolSecretValueSchema,
        scheme: proxyAuthSchemeSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((proxy, ctx) => {
    if (proxy.enabled && proxy.type === 'none') {
      ctx.addIssue({
        code: 'custom',
        path: ['type'],
        message: 'Enabled proxy requires a supported type',
      });
    }
    if (proxy.type === 'pac' && proxy.enabled && !proxy.pacUrl) {
      ctx.addIssue({ code: 'custom', path: ['pacUrl'], message: 'PAC proxy requires a URL' });
    }
    if (proxy.enabled && !['system', 'pac'].includes(proxy.type) && !proxy.host.trim()) {
      ctx.addIssue({ code: 'custom', path: ['host'], message: 'Enabled proxy requires a host' });
    }
  });
