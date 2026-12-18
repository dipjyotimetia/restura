import { describe, expect, it } from 'vitest';
import { assertBrokerUrlAllowed } from '../broker-guard';

describe('Arazzo broker guard', () => {
  it('allows loopback brokers only with --allow-localhost', async () => {
    await expect(
      assertBrokerUrlAllowed('kafka://127.0.0.1:9092', { allowLocalhost: false })
    ).rejects.toThrow();
    await expect(
      assertBrokerUrlAllowed('kafka://127.0.0.1:9092', { allowLocalhost: true })
    ).resolves.toBeInstanceOf(URL);
    await expect(
      assertBrokerUrlAllowed('mqtt://localhost:1883', { allowLocalhost: true })
    ).resolves.toBeInstanceOf(URL);
  });

  it('allows private brokers only with --allow-private-ips', async () => {
    await expect(
      assertBrokerUrlAllowed('mqtt://10.0.0.5:1883', { allowLocalhost: true })
    ).rejects.toThrow();
    await expect(
      assertBrokerUrlAllowed('mqtt://10.0.0.5:1883', {
        allowLocalhost: false,
        allowPrivateIps: true,
      })
    ).resolves.toBeInstanceOf(URL);
  });

  it('always refuses cloud metadata, credentials and unknown schemes', async () => {
    await expect(
      assertBrokerUrlAllowed('kafka://169.254.169.254:9092', {
        allowLocalhost: true,
        allowPrivateIps: true,
      })
    ).rejects.toThrow();
    await expect(
      assertBrokerUrlAllowed('mqtt://user:pw@broker.test:1883', { allowLocalhost: true })
    ).rejects.toThrow(/credentials/);
    await expect(
      assertBrokerUrlAllowed('http://broker.test', { allowLocalhost: true })
    ).rejects.toThrow(/must use/);
  });
});
