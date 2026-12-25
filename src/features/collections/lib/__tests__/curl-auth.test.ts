import { describe, expect, it } from 'vitest';
import { looksLikeCurl } from '@/features/http/lib/urlQuery';
import type { HttpRequest } from '@/types';
import { importCurlCommand } from '../importers/curl';

const load = (command: string) => {
  const { collection, warnings } = importCurlCommand(command);
  return { request: collection.items[0]?.request as HttpRequest, warnings };
};

describe('cURL auth schemes other than Basic', () => {
  it('signs with AWS Signature v4 instead of sending the keys as Basic auth', () => {
    const { request, warnings } = load(
      `curl --aws-sigv4 "aws:amz:eu-west-1:s3" --user "AK:SK" -H 'X-Amz-Security-Token: ST' https://h.test/x`
    );
    expect(request.auth).toEqual({
      type: 'aws-signature',
      awsSignature: {
        accessKey: 'AK',
        secretKey: 'SK',
        region: 'eu-west-1',
        service: 's3',
        sessionToken: 'ST',
      },
    });
    expect(request.headers).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('reads region and service from the host name when they are left out', () => {
    const scope = (url: string) => load(`curl --aws-sigv4 aws:amz ${url}`).request.auth;
    expect(scope('https://sqs.ap-southeast-2.amazonaws.com/')).toMatchObject({
      awsSignature: { accessKey: '', secretKey: '', region: 'ap-southeast-2', service: 'sqs' },
    });
    expect(scope('https://h.test/')).toMatchObject({
      awsSignature: { region: 'us-east-1', service: 'execute-api' },
    });
  });

  it.each([
    ['--aws-sigv4 osc:osc -u AK:SK', /^--aws-sigv4 osc /],
    ['--negotiate -u alice:pw', /^--negotiate /],
  ])('never falls back to Basic for %s', (flags, option) => {
    const { request, warnings } = load(`curl ${flags} https://h.test/`);
    expect(request.auth).toEqual({ type: 'none' });
    expect(warnings).toEqual([
      { kind: 'unsupported-option', option: expect.stringMatching(option) },
    ]);
  });
});

it('reads the name, type and leftover options of -F fields', () => {
  const { request, warnings } = load(
    `curl https://h.test -F 'a=@/tmp/x.csv;filename="my \\"x\\".csv";type=text/csv;charset=utf-8' -F 'b=1;type=text/plain;encoder=base64' -F 'c=@dir/y.bin'`
  );
  expect(request.body.formData).toMatchObject([
    { key: 'a', fileName: 'my "x".csv', contentType: 'text/csv;charset=utf-8', type: 'file' },
    { key: 'b', value: '1', contentType: 'text/plain' },
    { key: 'c', fileName: 'y.bin' },
  ]);
  expect(warnings).toContainEqual({
    kind: 'unsupported-option',
    option: '-F b=…;encoder=base64',
  });
});

it.each([
  '$ curl https://h.test/',
  '# list users\n\n  # as admin\ncurl https://h.test/',
  '% curl https://h.test/',
])('recognises a command copied from documentation: %j', (text) => {
  expect(looksLikeCurl(text)).toBe(true);
  expect(load(text).request.url).toBe('https://h.test/');
});

it('does not take other text for a command', () => {
  expect(looksLikeCurl('# curl https://h.test/')).toBe(false);
  expect(looksLikeCurl('https://h.test/curl x')).toBe(false);
});
