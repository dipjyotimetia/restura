import { ipcMain } from 'electron';
import { z } from 'zod';
import { IPC } from '../../shared/channels';
import { createValidatedHandler } from '../ipc/ipc-validators';
import {
  ExecutionCaCertSchema,
  ExecutionClientCertSchema,
  ExecutionProxySchema,
  HostCaCertSchema,
  HostClientCertSchema,
} from '../ipc/validators/core';

/** The complete renderer-authored policy that will govern desktop execution. */
export const ExecutionPolicySchema = z
  .object({
    security: z.object({ allowLocalhost: z.boolean(), allowPrivateIPs: z.boolean() }).strict(),
    proxy: ExecutionProxySchema,
    timeout: z.number().int().min(1).max(600_000),
    tls: z
      .object({
        verifySsl: z.boolean(),
        serverCipherOrder: z.boolean(),
        minTlsVersion: z.enum(['TLSv1', 'TLSv1.1', 'TLSv1.2', 'TLSv1.3']).optional(),
        cipherSuites: z
          .string()
          .max(16 * 1024)
          .optional(),
      })
      .strict(),
    certificates: z
      .object({
        clientCert: ExecutionClientCertSchema.optional(),
        caCert: ExecutionCaCertSchema.optional(),
        clientCertificates: z.array(HostClientCertSchema).max(100),
        caCertificates: z.array(HostCaCertSchema).max(100),
      })
      .strict(),
  })
  .strict();

export type ExecutionPolicy = z.infer<typeof ExecutionPolicySchema>;

const safeDefaultPolicy: ExecutionPolicy = {
  security: { allowLocalhost: true, allowPrivateIPs: false },
  proxy: { enabled: false, type: 'http', host: '', port: 8080, bypassList: [] },
  timeout: 30_000,
  tls: { verifySsl: true, serverCipherOrder: false },
  certificates: { clientCertificates: [], caCertificates: [] },
};

let policy: ExecutionPolicy = safeDefaultPolicy;
let acknowledged = false;

/**
 * Returns a parsed copy so callers cannot mutate the main-process snapshot.
 * Adapters will consume this after they opt into execution-policy enforcement.
 */
export function getExecutionPolicy(): ExecutionPolicy {
  return ExecutionPolicySchema.parse(policy);
}

/** True only once main has accepted a renderer-provided, validated snapshot. */
export function isExecutionPolicyReady(): boolean {
  return acknowledged;
}

/**
 * Enforcement hook for outbound adapters. It deliberately fails closed before
 * the renderer's hydrated settings have been accepted by the main process.
 */
export function assertExecutionPolicyReady(): void {
  if (!acknowledged) {
    throw new Error('Execution policy has not been acknowledged by the renderer');
  }
}

/** Parse before replacing the policy so rejected IPC can never partially update it. */
export function setExecutionPolicy(next: unknown): ExecutionPolicy {
  policy = ExecutionPolicySchema.parse(next);
  acknowledged = true;
  return getExecutionPolicy();
}

export function registerExecutionPolicyIPC(): void {
  ipcMain.handle(
    IPC.security.setExecutionPolicy,
    createValidatedHandler(
      IPC.security.setExecutionPolicy,
      ExecutionPolicySchema,
      (next): { ok: true } => {
        setExecutionPolicy(next);
        return { ok: true };
      }
    )
  );
}
