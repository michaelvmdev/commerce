import { describe, expect, it } from 'vitest';
import { storeMediaUrl } from './media';

describe('storeMediaUrl', () => {
  it('routes backend file paths through the BFF', () => {
    expect(storeMediaUrl('/api/v1/files/abc')).toBe('/api/store/files/abc');
  });

  it('keeps absolute URLs', () => {
    expect(storeMediaUrl('https://blob.vercel-storage.com/x.png')).toBe(
      'https://blob.vercel-storage.com/x.png',
    );
  });
});
