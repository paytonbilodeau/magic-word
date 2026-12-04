import { z } from 'zod';
import { matchesKeywords, normalizeAliases } from './keywords.mjs';

export const aliasInput = z.array(z.string().trim().min(1).max(80).regex(/^[^,*]*[\p{L}\p{N}][^,*]*$/u)).max(20);
type KeywordRule = { keyword: string; aliases?: string | null };

export function readAliases(rule: { aliases?: string | null; keyword: string }): string[] {
  return rule.aliases ? normalizeAliases(JSON.parse(rule.aliases), rule.keyword) : [];
}

// A legacy rule retains its old priority. An explicit alias must identify exactly one offer
// within this source and media scope. A wildcard can still serve as a fallback.
export function chooseKeywordRule<T extends KeywordRule>(rules: T[], text: string, wildcard = true) {
  const specific = rules.filter(r => matchesKeywords(r.keyword.split(',').filter(k => k.trim() !== '*').join(','), text, readAliases(r)));
  const aliasMatched = specific.some(r => matchesKeywords('', text, readAliases(r)));
  if (aliasMatched) return { rule: specific.length === 1 ? specific[0] : undefined, ambiguous: specific.length > 1 };
  return { rule: wildcard ? rules.find(r => matchesKeywords(r.keyword, text)) : specific[0], ambiguous: false };
}
