import { z } from 'zod';

// Kafka record text fields as they cross IPC: UTF-8 text or strict Base64.

const strictBase64 = (max: number) =>
  z
    .string()
    .max(max)
    .refine(
      (value) =>
        value.length % 4 === 0 &&
        /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value),
      'Invalid Base64 payload'
    );

export const KafkaDataFieldSchema = (max: number) =>
  z.discriminatedUnion('encoding', [
    z.object({ encoding: z.literal('utf8'), data: z.string().max(max) }).strict(),
    z.object({ encoding: z.literal('base64'), data: strictBase64(max) }).strict(),
  ]);
