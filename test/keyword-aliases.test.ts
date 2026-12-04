import { expect, it } from 'vitest';
import { matchesKeywords, normalizeAliases } from '../src/keywords.mjs';
import { chooseKeywordRule } from '../src/keyword-rules';

it('deduplicates configured whole words and phrases using case and Unicode normalization', () => {
  const aliases=normalizeAliases([' Design help ', 'DESIGN-help','GUIDE','café','cafe\u0301'],'guide, sketches');
  expect(aliases).toEqual(['Design help','café']);
  expect(matchesKeywords('guide, sketches','PLEASE send Design-help!',aliases)).toBe(true);
  expect(matchesKeywords('guide, sketches','A CAFE\u0301',aliases)).toBe(true);
  expect(matchesKeywords('guide, sketches','misguided design helper',aliases)).toBe(false);
  expect(matchesKeywords('guide','gude',aliases)).toBe(false);
  for (const bad of [[''],['*'],['two,three'],[9],Array(21).fill('x'),['x'.repeat(81)],null]) expect(()=>normalizeAliases(bad)).toThrow();
});
it('preserves existing wildcard ordering and reserves one explicit alias for its own offer', () => {
  const legacy=[{keyword:'*'},{keyword:'guide, video'}];
  expect(chooseKeywordRule(legacy,'guide').rule).toEqual(legacy[0]);
  expect(chooseKeywordRule([...legacy,{keyword:'offer',aliases:'["clip"]'}],'clip').rule?.keyword).toBe('offer');
  expect(chooseKeywordRule([...legacy,{keyword:'offer',aliases:'["guide"]'}],'guide').ambiguous).toBe(true);
});
