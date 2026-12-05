/**
 * Each module's brand colour, shared by the web and Android clients for logo tiles and accents.
 * Installed extensions get a stable colour derived from their id.
 */
export const MODULE_COLORS: Readonly<Record<string, string>> = {
  tasks: '#2563EB',
  chat: '#7C3AED',
  calls: '#12A150',
  telegram: '#229ED9',
  goals: '#059669',
  ideas: '#D97706',
  documents: '#0284C7',
  boards: '#DB2777',
  expenses: '#0D9488',
  media: '#EA580C',
  vault: '#475467',
  ai: '#7C5CFF',
};

const EXTENSION_PALETTE = ['#4F46E5', '#0891B2', '#65A30D', '#C026D3', '#E11D48', '#CA8A04', '#0F766E', '#9333EA'] as const;

export function moduleColor(id: string): string {
  const known = MODULE_COLORS[id];
  if (known) return known;
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return EXTENSION_PALETTE[hash % EXTENSION_PALETTE.length];
}
