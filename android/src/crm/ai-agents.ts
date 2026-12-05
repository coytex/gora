import type { AiKey } from './ai-i18n';

/**
 * The AI workers a project assistant starts get a face, a name and a number (01, 02…), so a group
 * of helpers working side by side is easy to tell apart. Shared by the web and Android clients:
 * the portrait is a list of simple shapes each client draws with its own SVG library.
 */
type Hair = 'short' | 'side' | 'long' | 'bun' | 'bob' | 'curly' | 'wavy' | 'bald' | 'receding' | 'bangs';
type Persona = { hair: Hair; glasses?: 'round' | 'square'; beard?: 'beard' | 'long' | 'mustache' };

/** Names live in the catalog as ai.agent.name.1…16, in this order. */
const PERSONAS: readonly Persona[] = [
  { hair: 'long' },
  { hair: 'side' },
  { hair: 'bun' },
  { hair: 'side', beard: 'mustache' },
  { hair: 'curly', glasses: 'round' },
  { hair: 'short', beard: 'beard' },
  { hair: 'bob' },
  { hair: 'wavy', glasses: 'square' },
  { hair: 'bangs' },
  { hair: 'receding', beard: 'long' },
  { hair: 'wavy' },
  { hair: 'receding' },
  { hair: 'bun', glasses: 'round' },
  { hair: 'curly' },
  { hair: 'bob', glasses: 'square' },
  { hair: 'bald', beard: 'mustache' },
];

/** Which helper a card is: the answer that started it and its number there. Older tasks have only an id. */
export type AgentRef = { taskId: string; replyId?: string | null; index?: number | null };

function hash(seed: string) {
  let value = 2166136261;
  for (let index = 0; index < seed.length; index++) { value ^= seed.charCodeAt(index); value = Math.imul(value, 16777619); }
  return value >>> 0;
}

/** Helpers of one answer always get different people. */
export function agentPersona(ref: AgentRef): number {
  return (hash(ref.replyId || ref.taskId) + Math.max(1, ref.index ?? 1) - 1) % PERSONAS.length;
}
export const agentNameKey = (persona: number) => `ai.agent.name.${(persona % PERSONAS.length) + 1}` as AiKey;
export const agentNumber = (ref: Pick<AgentRef, 'index'>) => String(Math.max(1, ref.index ?? 1)).padStart(2, '0');

export type AgentShape =
  | { kind: 'circle'; cx: number; cy: number; r: number; fill?: string; stroke?: string; width?: number }
  | { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number; fill?: string; stroke?: string; width?: number }
  | { kind: 'rect'; x: number; y: number; w: number; h: number; rx: number; fill?: string; stroke?: string; width?: number }
  | { kind: 'path'; d: string; fill?: string; stroke?: string; width?: number };

const INK = '#141416', PAPER = '#FFFFFF', BACK = '#ECEBE8';

const HAIR: Record<Hair, AgentShape[]> = {
  short: [{ kind: 'path', d: 'M10.1 14.4C9.6 9.7 12.3 7.3 16 7.3s6.4 2.4 5.9 7.1c-1.3-2.4-3.5-3.5-5.9-3.5-2.5 0-4.6 1.1-5.9 3.5Z', fill: INK }],
  side: [{ kind: 'path', d: 'M10.1 14.8C9.4 9.4 12.4 7.1 16.3 7.2c3.7.1 6.3 2.6 5.7 7.3-1-2.8-3.4-4.3-6.6-4.3-1.1 1.2-3.1 2.3-5.3 4.6Z', fill: INK }],
  long: [{ kind: 'path', d: 'M9.3 15.2c-.9-5.7 2.4-8.3 6.7-8.3s7.6 2.6 6.7 8.3l.5 8.5c-1 .8-2.3 1.1-3.2.8l-.2-7.9c-.3-2.7-1.7-4.5-3.8-5.3-2.1.8-3.5 2.6-3.8 5.3l-.2 7.9c-.9.3-2.2 0-3.2-.8Z', fill: INK }],
  bun: [{ kind: 'path', d: 'M10.1 14.4C9.6 9.7 12.3 7.3 16 7.3s6.4 2.4 5.9 7.1c-1.3-2.4-3.5-3.5-5.9-3.5-2.5 0-4.6 1.1-5.9 3.5Z', fill: INK }, { kind: 'circle', cx: 16, cy: 5.9, r: 2.4, fill: INK }],
  bob: [{ kind: 'path', d: 'M9.5 19c-1.3-6.6 1.6-11.6 6.5-11.6s7.8 5 6.5 11.6c-.7.4-1.5.5-2.1.3.3-3.6-.6-6.6-4.4-7.9-3.8 1.3-4.7 4.3-4.4 7.9-.6.2-1.4.1-2.1-.3Z', fill: INK }],
  curly: [
    { kind: 'circle', cx: 10.9, cy: 11.4, r: 2.2, fill: INK }, { kind: 'circle', cx: 12.9, cy: 8.9, r: 2.4, fill: INK }, { kind: 'circle', cx: 16, cy: 7.9, r: 2.6, fill: INK },
    { kind: 'circle', cx: 19.1, cy: 8.9, r: 2.4, fill: INK }, { kind: 'circle', cx: 21.1, cy: 11.4, r: 2.2, fill: INK },
  ],
  wavy: [{ kind: 'path', d: 'M9.7 15.6c-1-4.9 1.3-8.2 4.7-8.7 1.1-.8 2.7-.9 3.7-.2 3.3.4 5.2 3.8 4.3 8.9-.8-1.7-1.7-2.7-2.9-3.3-.8.9-2.1 1.2-3.3.8-1.5.6-2.9.5-3.8-.3-1 .7-2 1.6-2.7 2.8Z', fill: INK }],
  bald: [{ kind: 'path', d: 'M10.3 15.8c-.4-1.7 0-3 .9-3.9M21.7 15.8c.4-1.7 0-3-.9-3.9', stroke: INK, width: 1.5 }],
  receding: [{ kind: 'path', d: 'M10.2 14.4c.1-3.7 1.6-5.8 3.7-6.4-1 1.5-1.4 3.3-1.4 5.2ZM21.8 14.4c-.1-3.7-1.6-5.8-3.7-6.4 1 1.5 1.4 3.3 1.4 5.2Z', fill: INK }],
  bangs: [
    { kind: 'path', d: 'M9.3 15.2c-.9-5.7 2.4-8.3 6.7-8.3s7.6 2.6 6.7 8.3l.5 8.5c-1 .8-2.3 1.1-3.2.8l-.2-7.9c-.3-2.7-1.7-4.5-3.8-5.3-2.1.8-3.5 2.6-3.8 5.3l-.2 7.9c-.9.3-2.2 0-3.2-.8Z', fill: INK },
    { kind: 'path', d: 'M10.1 12.9c1.5-3.6 10.2-3.6 11.8 0-2.1 1-9.7 1-11.8 0Z', fill: INK },
  ],
};

/** Line art of one helper on a light disc, in a 32×32 box. */
export function agentPortrait(persona: number): AgentShape[] {
  const look = PERSONAS[((persona % PERSONAS.length) + PERSONAS.length) % PERSONAS.length];
  const shapes: AgentShape[] = [
    { kind: 'circle', cx: 16, cy: 16, r: 16, fill: BACK },
    { kind: 'path', d: 'M6.2 32c.8-4.9 4.6-7.2 9.8-7.2s9 2.3 9.8 7.2Z', fill: PAPER, stroke: INK, width: 1.1 },
    { kind: 'path', d: 'M13.5 25.1 16 28.1l2.5-3', stroke: INK, width: 1 },
    { kind: 'path', d: 'M14.2 21.6v3.4M17.8 21.6v3.4', stroke: INK, width: 1 },
  ];
  if (look.hair === 'long' || look.hair === 'bangs') shapes.push(HAIR[look.hair][0]);
  shapes.push(
    { kind: 'ellipse', cx: 16, cy: 15.4, rx: 5.9, ry: 6.8, fill: PAPER, stroke: INK, width: 1.1 },
    { kind: 'circle', cx: 13.7, cy: 15.7, r: 0.75, fill: INK },
    { kind: 'circle', cx: 18.3, cy: 15.7, r: 0.75, fill: INK },
    { kind: 'path', d: 'M12.6 13.8l1.9-.3M17.5 13.5l1.9.3', stroke: INK, width: 0.8 },
    { kind: 'path', d: 'M16 16.4v1.6l-.6.3', stroke: INK, width: 0.7 },
  );
  if (look.beard === 'beard' || look.beard === 'long') {
    shapes.push({ kind: 'path', d: look.beard === 'long' ? 'M10.4 17.4c.1 6 2.6 9.4 5.6 9.4s5.5-3.4 5.6-9.4c-.9 1.6-2 2.4-3 2.6-.6-.7-1.6-1.1-2.6-1.1s-2 .4-2.6 1.1c-1-.2-2.1-1-3-2.6Z' : 'M10.6 17.6c.3 4.4 2.6 6.6 5.4 6.6s5.1-2.2 5.4-6.6c-.9 1.4-2 2.1-2.9 2.3-.6-.7-1.5-1-2.5-1s-1.9.3-2.5 1c-.9-.2-2-.9-2.9-2.3Z', fill: INK });
    shapes.push({ kind: 'path', d: 'M14.8 19.9c.8.5 1.6.5 2.4 0', stroke: PAPER, width: 0.9 });
  } else {
    shapes.push({ kind: 'path', d: 'M14.7 19.6c.8.6 1.8.6 2.6 0', stroke: INK, width: 0.9 });
  }
  if (look.beard === 'mustache') shapes.push({ kind: 'path', d: 'M13.7 18.7c.9-.7 1.7-.7 2.3-.1.6-.6 1.4-.6 2.3.1-.8.8-1.7.9-2.3.4-.6.5-1.5.4-2.3-.4Z', fill: INK });
  if (look.hair !== 'long' && look.hair !== 'bangs') shapes.push(...HAIR[look.hair]);
  else shapes.push(HAIR[look.hair][1] ?? { kind: 'path', d: 'M10.4 13.4c1.3-4.6 9.9-4.6 11.2 0-1.9-1.9-9.3-1.9-11.2 0Z', fill: INK });
  if (look.glasses === 'round') shapes.push({ kind: 'circle', cx: 13.7, cy: 15.7, r: 1.9, stroke: INK, width: 0.9 }, { kind: 'circle', cx: 18.3, cy: 15.7, r: 1.9, stroke: INK, width: 0.9 }, { kind: 'path', d: 'M15.6 15.5h.8', stroke: INK, width: 0.9 });
  if (look.glasses === 'square') shapes.push({ kind: 'rect', x: 11.7, y: 14.3, w: 4, h: 2.9, rx: 0.7, stroke: INK, width: 0.9 }, { kind: 'rect', x: 16.3, y: 14.3, w: 4, h: 2.9, rx: 0.7, stroke: INK, width: 0.9 }, { kind: 'path', d: 'M15.7 15.3h.6', stroke: INK, width: 0.9 });
  return shapes;
}

export type AgentTone = 'queued' | 'running' | 'waiting' | 'done' | 'failed' | 'cancelled';
/**
 * How far a helper got, for the dotted progress strip. A worker has no known number of steps, so a
 * running one fills gradually with each step and never looks finished until it is.
 */
export function agentProgress(card: { status: string; steps?: number | null }): { tone: AgentTone; filled: number } {
  const tone = (['queued', 'running', 'waiting', 'done', 'failed', 'cancelled'].includes(card.status) ? card.status : 'queued') as AgentTone;
  if (tone === 'done') return { tone, filled: 1 };
  if (tone === 'queued') return { tone, filled: 0 };
  return { tone, filled: Math.min(0.88, 0.12 + (card.steps ?? 0) * 0.08) };
}
