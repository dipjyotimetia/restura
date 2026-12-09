/**
 * Minimal, dependency-free reader for the two S3 XML bodies sync needs:
 * ListObjectsV2 results and `<Error><Code>`. Not a general XML parser: it
 * matches flat, well-known elements and decodes the five predefined entities
 * plus numeric references.
 */

export interface S3ListedObject {
  key: string;
  size: number;
  etag: string | undefined;
}

export interface S3ListPage {
  keys: S3ListedObject[];
  isTruncated: boolean;
  nextContinuationToken: string | undefined;
}

export function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (_, ref: string) => {
    switch (ref) {
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'amp':
        return '&';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        const code = ref.startsWith('#x')
          ? Number.parseInt(ref.slice(2), 16)
          : Number(ref.slice(1));
        return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : '';
      }
    }
  });
}

function element(xml: string, name: string): string | undefined {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return match ? decodeXmlEntities(match[1] ?? '') : undefined;
}

export function parseListObjectsV2(xml: string): S3ListPage {
  const keys: S3ListedObject[] = [];
  for (const match of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const block = match[1] ?? '';
    const key = element(block, 'Key');
    if (key === undefined) continue;
    const size = Number(element(block, 'Size') ?? '0');
    keys.push({ key, size: Number.isFinite(size) ? size : 0, etag: element(block, 'ETag') });
  }
  return {
    keys,
    isTruncated: element(xml, 'IsTruncated') === 'true',
    nextContinuationToken: element(xml, 'NextContinuationToken'),
  };
}

/** The `<Code>` of an S3 error body, only when it is a plain identifier. */
export function parseS3ErrorCode(xml: string): string | undefined {
  const code = element(xml, 'Code');
  return code && /^[A-Za-z0-9.]{1,64}$/.test(code) ? code : undefined;
}
