// Keep matching identical in the Worker and local CLI. Punctuation delimits words.
export const normalizeKeyword = (value) =>
  value.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function normalizeAliases(input, keyword = '') {
  if (!Array.isArray(input) || input.length > 20) throw TypeError('Use up to 20 keyword aliases.');
  const seen = new Set(keyword.split(',').map(normalizeKeyword));
  const aliases = [];
  for (const value of input) {
    if (typeof value !== 'string') throw TypeError('Each alias must be a word or phrase.');
    const alias = value.trim();
    const normalized = normalizeKeyword(alias);
    if (!normalized || alias.length > 80 || /[,*]/.test(alias))
      throw TypeError('Each alias needs letters or numbers, at most 80 characters, and no commas or wildcards.');
    if (!seen.has(normalized)) aliases.push(alias);
    seen.add(normalized);
  }
  return aliases;
}

export function matchesKeywords(keyword, text, aliases = []) {
  const words = ' ' + normalizeKeyword(text) + ' ';
  const contains = (term) => {
    const phrase = normalizeKeyword(term);
    return phrase.length > 0 && words.includes(' ' + phrase + ' ');
  };
  return keyword.split(',').some(term => term.trim() === '*' || contains(term)) || aliases.some(contains);
}
