export function normalizeKeyword(value: string): string;
export function normalizeAliases(input: unknown, keyword?: string): string[];
export function matchesKeywords(keyword: string, text: string, aliases?: string[]): boolean;
