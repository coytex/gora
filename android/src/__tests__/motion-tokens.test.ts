import fs from 'fs';
import path from 'path';
import {amount, duration, exitOf, metrics, springs, toastMs, tweens} from '../motion-tokens';

const root = path.resolve(__dirname, '..', '..');
const files = (dir: string): string[] => fs.readdirSync(dir, {withFileTypes: true}).flatMap(entry => {
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) return entry.name === '__tests__' || entry.name === 'node_modules' ? [] : files(full);
  return /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [full] : [];
});
const sources = [...files(path.join(root, 'src')), path.join(root, 'App.tsx')];

describe('motion tokens (inventory-motion.md §3)', () => {
  it('has the six web presets, every one with a rest threshold so the tail ends', () => {
    expect(Object.keys(springs).sort()).toEqual(['morph', 'pop', 'press', 'release', 'smooth', 'snap']);
    for (const preset of Object.values(springs)) {
      expect(preset.restDisplacementThreshold).toBeGreaterThan(0);
      expect(preset.restSpeedThreshold).toBeGreaterThan(0);
      expect(preset.mass).toBe(1);
    }
  });
  it('big things never bounce: smooth is clamped and critically damped', () => {
    const damping = (preset: {stiffness: number; damping: number; mass: number}) => preset.damping / (2 * Math.sqrt(preset.stiffness * preset.mass));
    expect(springs.smooth.overshootClamping).toBe(true);
    expect(damping(springs.smooth)).toBeGreaterThanOrEqual(.99);
    expect(damping(springs.press)).toBeGreaterThan(.95);
    expect(damping(springs.pop)).toBeLessThan(.7);
  });
  it('exits take 70% of the enter: a toast leaves in 126 ms, a sheet in 160', () => {
    expect(exitOf(duration.d2)).toBe(126);
    expect(tweens.toastExit.duration).toBe(126);
    expect(tweens.sheetExit.duration).toBe(160);
    expect(tweens.route.duration).toBe(300);
  });
  it('amounts and lifetimes match the spec', () => {
    expect(amount.pressScale).toBe(.98);
    expect(amount.tapScale).toBe(.94);
    expect(amount.rise).toBe(8);
    expect(amount.stagger).toBe(40);
    expect(amount.staggerRows).toBe(8);
    expect([...amount.shake]).toEqual([0, -6, 6, -3, 3, 0]);
    expect(toastMs.action).toBe(6000);
    expect(toastMs.plain).toBe(2600);
    expect(metrics.hit).toBe(44);
    expect(metrics.dockInset).toBe(52);
  });
  it('no screen or component writes an inline spring: only motion-tokens.ts has damping/stiffness', () => {
    const offenders = sources.filter(file => !file.endsWith('motion-tokens.ts')).filter(file => /\b(damping|stiffness)\s*:/.test(fs.readFileSync(file, 'utf8')));
    expect(offenders.map(file => path.relative(root, file))).toEqual([]);
  });
  it('Animated.spring is only called by the shared helper (motion.tsx)', () => {
    const offenders = sources.filter(file => !file.endsWith(path.join('src', 'motion.tsx'))).filter(file => /Animated\.spring\(/.test(fs.readFileSync(file, 'utf8')));
    expect(offenders.map(file => path.relative(root, file))).toEqual([]);
  });
  it('the old private reduce-motion hook is gone: Skeleton re-exports the one in motion.tsx', () => {
    expect(fs.readFileSync(path.join(root, 'src/components/Skeleton.tsx'), 'utf8')).not.toMatch(/AccessibilityInfo/);
  });
});
