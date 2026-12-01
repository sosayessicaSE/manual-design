import { describe, it, expect } from 'vitest';
import { validateSnapshot, validateEdits, toSnapshot } from '../src/capture/format';

const base = () => toSnapshot({ html: '<!doctype html><p data-md-id="1">hi</p>', title: 'T', docWidth: 1440, docHeight: 2000, imageUrls: [],
  elements: [{ id: 1, parent: null, tag: 'p', x: 0, y: 0, w: 10, h: 10, label: 'hi', display: 'block' }] }, { url: 'https://getcultiva.com/', viewport: { w: 1440, h: 900 }, source: 'extension' });

describe('snapshot format', () => {
  it('round-trips a snapshot made with toSnapshot', () => {
    const s = base();
    expect(validateSnapshot(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });
  it('drops unknown fields and clamps labels', () => {
    const s: any = { ...base(), extra: 'x' }; s.elements[0].label = 'x'.repeat(500); s.elements[0].junk = 1;
    const v: any = validateSnapshot(s);
    expect(v.extra).toBeUndefined(); expect(v.elements[0].junk).toBeUndefined(); expect(v.elements[0].label.length).toBe(200);
  });
  it.each([
    ['wrong format', { format: 'other' }], ['newer version', { version: 2 }], ['javascript url', { url: 'javascript:alert(1)' }],
    ['no html', { html: '' }], ['huge viewport', { viewport: { w: 99999, h: 900 } }], ['bad element', { elements: [{ id: 'x' }] }],
  ])('rejects %s', (_, patch) => {
    expect(() => validateSnapshot({ ...base(), ...patch })).toThrow(/Invalid snapshot/);
  });
  it('keeps extra fields on edits documents', () => {
    const e = validateEdits({ source: 'claude', edits: [{ id: 3, source: { selector: '.hero' } }] });
    expect(e.source).toBe('claude'); expect((e.edits[0] as any).source.selector).toBe('.hero'); expect(e.updatedAt).toBeTruthy();
    expect(() => validateEdits({ edits: [{}] })).toThrow();
  });
});

import { faceMatches } from '../src/capture/fidelity';
describe('font face matching', () => {
  it('matches static and variable fonts by weight range and style', () => {
    expect(faceMatches('400 normal', '400', 'normal')).toBe(true);
    expect(faceMatches('700 normal', '400', 'normal')).toBe(false);
    expect(faceMatches('1 1000 normal', '100 900', 'normal')).toBe(true); // Stripe's Sohne
    expect(faceMatches('1 1000 normal', '400', 'normal')).toBe(true);
    expect(faceMatches('400 italic', '400', 'normal')).toBe(false);
    expect(faceMatches('400 italic', '300 700', 'italic')).toBe(true);
  });
});
