const fillers = /^(a|an|the|for|of|on|my|me|your|we|you|i|is|do|does|are|can|how|much|many|what|when|to|and|in|at|it|s)$/

function tokenize(value: string): string[] {
  return value.toLowerCase().match(/[a-z0-9]+/g) ?? []
}

export function guideQuery(query: string) {
  const tokens = tokenize(query)
  const keywords = tokens.filter(word => !fillers.test(word))
  return keywords.length ? keywords : tokens
}

export function matchesGuide(terms: string, words: string[]) {
  if (!words.length) return true
  const tokens = tokenize(terms)
  return words.every(word => /^\d+$/.test(word)
    ? tokens.includes(word)
    : tokens.some(token => token.startsWith(word)))
}
