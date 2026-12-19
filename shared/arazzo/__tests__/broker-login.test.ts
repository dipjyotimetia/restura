import { describe, expect, it } from 'vitest';
import {
  brokerLoginKeys,
  findBrokerLogin,
  isKafkaSaslMechanism,
  listBrokerServers,
} from '../broker-login';
import type { ArazzoSources } from '../sources';

describe('brokerLoginKeys and findBrokerLogin', () => {
  it('lists the server-specific key before the source key', () => {
    expect(brokerLoginKeys({ source: 'events', serverName: 'prod' })).toEqual([
      'events.prod',
      'events',
    ]);
    expect(brokerLoginKeys({ source: 'events' })).toEqual(['events']);
  });

  it('finds the most specific login, falls back to the source, and ignores inherited keys', () => {
    const logins = { events: { username: 'all' }, 'events.prod': { username: 'prod' } };
    expect(findBrokerLogin(logins, { source: 'events', serverName: 'prod' })).toEqual({
      key: 'events.prod',
      login: { username: 'prod' },
    });
    expect(findBrokerLogin(logins, { source: 'events', serverName: 'dev' })).toEqual({
      key: 'events',
      login: { username: 'all' },
    });
    expect(findBrokerLogin(logins, { source: 'toString' })).toBeUndefined();
    expect(findBrokerLogin(undefined, { source: 'events' })).toBeUndefined();
  });
});

describe('isKafkaSaslMechanism', () => {
  it('accepts only the supported SASL mechanisms', () => {
    expect(isKafkaSaslMechanism('SCRAM-SHA-512')).toBe(true);
    expect(isKafkaSaslMechanism('GSSAPI')).toBe(false);
  });
});

describe('listBrokerServers', () => {
  it('lists Kafka and MQTT servers of AsyncAPI sources only', () => {
    const sources: ArazzoSources = {
      api: { type: 'openapi', url: './a', document: { servers: { s: { protocol: 'kafka' } } } },
      empty: { type: 'asyncapi', url: './e', document: null },
      noServers: { type: 'asyncapi', url: './n', document: { asyncapi: '3.0.0' } },
      events: {
        type: 'asyncapi',
        url: './events',
        document: {
          servers: {
            kafka: { protocol: 'Kafka-Secure', host: 'k:9093', security: [{}] },
            mqtt: { protocol: 'mqtts' },
            sse: { protocol: 'https', host: 'h' },
            unnamed: { host: 'x' },
            broken: null,
            text: 'x',
          },
        },
      },
    };
    expect(listBrokerServers(sources)).toEqual([
      {
        key: 'events.kafka',
        source: 'events',
        server: 'kafka',
        protocol: 'kafka',
        host: 'k:9093',
        requiresAuth: true,
      },
      {
        key: 'events.mqtt',
        source: 'events',
        server: 'mqtt',
        protocol: 'mqtt',
        host: '',
        requiresAuth: false,
      },
    ]);
  });
});
