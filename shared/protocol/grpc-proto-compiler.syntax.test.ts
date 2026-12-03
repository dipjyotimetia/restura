import { describe, expect, it } from 'vitest';
import { compileProtoFiles } from './grpc-proto-compiler';

describe('G-13: syntax detection', () => {
  const syntaxOf = (content: string): string | undefined =>
    compileProtoFiles([{ path: 'a.proto', content }]).find((f) => f.name === 'a.proto')?.syntax;

  it('a file without a syntax statement is proto2 (protoc behaviour)', () => {
    expect(syntaxOf('package p; message M { optional int32 a = 1; }')).toBe('proto2');
  });

  it('an explicit proto3 file stays proto3', () => {
    expect(syntaxOf('syntax = "proto3"; package p; message M { int32 a = 1; }')).toBe('proto3');
  });

  it('a commented-out syntax line does not count', () => {
    expect(
      syntaxOf('// syntax = "proto3";\n/* syntax = "proto3"; */\npackage p; message M {}')
    ).toBe('proto2');
    expect(syntaxOf('// syntax = "proto2";\nsyntax = "proto3"; package p; message M {}')).toBe(
      'proto3'
    );
  });
});
