/**
 * AWS MSK IAM authentication (#918). The token signer (a SigV4-presigned
 * `kafka-cluster:Connect` URL on the shared Web Crypto presigner) and its
 * refreshing provider live in `@shared/protocol/kafka-sasl-token`, shared with
 * the CLI; main supplies the credentials (static keys or a named profile).
 */
export {
  createMskIamTokenProvider,
  generateMskIamToken,
  MSK_IAM_TOKEN_TTL_SECONDS,
  MSK_IAM_USER_AGENT,
  type MskIamCredentials,
} from '@shared/protocol/kafka-sasl-token';
