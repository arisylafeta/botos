export type RuleVocabulary = { bots: never[]; tools: never[]; scopes: never[] };
export const loadRuleVocabulary = async (
  _db?: unknown,
): Promise<RuleVocabulary> => ({ bots: [], tools: [], scopes: [] });
