import type { S3Addressing } from '@shared/sync/s3';

export type S3PresetId = 'aws' | 'r2' | 'minio' | 'b2' | 'wasabi';

export interface S3Preset {
  id: S3PresetId;
  label: string;
  defaultRegion: string;
  addressing: S3Addressing;
  /** Endpoint for a region (or the account id for R2). */
  endpoint: (regionOrAccount: string) => string;
  hint: string;
}

export const S3_PRESETS: readonly S3Preset[] = [
  {
    id: 'aws',
    label: 'Amazon S3',
    defaultRegion: 'us-east-1',
    addressing: 'virtual',
    endpoint: (region) => `https://s3.${region}.amazonaws.com`,
    hint: 'Use the bucket region.',
  },
  {
    id: 'r2',
    label: 'Cloudflare R2',
    defaultRegion: 'auto',
    addressing: 'path',
    endpoint: (account) => `https://${account || '<account-id>'}.r2.cloudflarestorage.com`,
    hint: 'Region is "auto"; replace <account-id> with your Cloudflare account id.',
  },
  {
    id: 'minio',
    label: 'MinIO',
    defaultRegion: 'us-east-1',
    addressing: 'path',
    endpoint: () => 'http://localhost:9000',
    hint: 'Self-hosted. Web needs a public endpoint unless the server sets ALLOW_PRIVATE_IPS.',
  },
  {
    id: 'b2',
    label: 'Backblaze B2',
    defaultRegion: 'us-west-004',
    addressing: 'virtual',
    endpoint: (region) => `https://s3.${region}.backblazeb2.com`,
    hint: 'Use the S3 endpoint region shown on the bucket page.',
  },
  {
    id: 'wasabi',
    label: 'Wasabi',
    defaultRegion: 'us-east-1',
    addressing: 'virtual',
    endpoint: (region) => `https://s3.${region}.wasabisys.com`,
    hint: 'Use the bucket region.',
  },
];
