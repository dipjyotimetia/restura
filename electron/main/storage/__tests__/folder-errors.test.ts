// @vitest-environment node
import * as os from 'node:os';
import { describe, expect, it } from 'vitest';
import { noCollectionInFolder, outsideAllowedFolder } from '../folder-errors';

describe('messages for a folder that does not open', () => {
  it('tell a missing folder from one without a collection', () => {
    expect(noCollectionInFolder('/home/me/nope', false)).toBe(
      'This folder does not exist: /home/me/nope'
    );
    expect(noCollectionInFolder('/home/me/x', true)).toContain('no opencollection.yml');
  });

  it('name the folder a typed path has to be in', () => {
    expect(outsideAllowedFolder()).toContain(os.homedir());
  });
});
