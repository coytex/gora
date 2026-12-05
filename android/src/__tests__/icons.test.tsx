import fs from 'fs';
import path from 'path';
import {iconNames} from '../icons';

const source = fs.readFileSync(path.resolve(__dirname, '..', 'icons.tsx'), 'utf8');
/** Every glyph the area specs of the plan name (B §0.2, C §0, D §0.2), one per item. */
const NAMED = [
  'diff', 'grid', 'terminal', 'plug', 'tablet', 'branch', 'commit', 'pull-request', 'merge', 'flag', 'id-card', 'maximize', 'rotate-ccw', 'pointer', 'bug', 'stop', 'eraser', 'power', 'clipboard', 'type',
  'server', 'book', 'bot', 'puzzle', 'gauge', 'sliders', 'waveform', 'activity', 'cloud', 'file-text', 'cpu', 'blocks', 'graph',
  'tab-chat', 'tab-tasks', 'tab-preview', 'tab-changes', 'tab-project', 'chat', 'tasks', 'globe', 'folder', 'target', 'list', 'settings', 'layers', 'check-circle', 'refresh', 'more', 'clock', 'arrow-up', 'arrow-down', 'eye', 'copy', 'trash', 'edit', 'image', 'link', 'shield', 'alert', 'play', 'pause', 'external', 'share', 'smartphone', 'laptop', 'keyboard', 'zap', 'info',
  'check', 'close', 'search', 'file', 'video', 'camera', 'download', 'sparkles', 'chevron-left', 'chevron-right', 'arrow-left',
  'users', 'bell', 'calendar', 'kanban', 'sprout', 'chart', 'wallet', 'repeat', 'user', 'notebook-pen', 'star', 'arrow-up-right', 'dollar', 'lock', 'unlock', 'mic', 'volume', 'phone', 'bookmark', 'palette', 'home', 'apps', 'upload', 'undo', 'paperclip',
];
describe('glyphs', () => {
  it('has every glyph the area specs name', () => {
    expect(NAMED.filter(name => !(iconNames as string[]).includes(name))).toEqual([]);
  });
  it('gives each item its own shape: no two glyph names draw the same thing', () => {
    const shapes = new Map<string, string>();
    const duplicates: string[] = [];
    const body = source.slice(source.indexOf('const icons = {'), source.indexOf('} satisfies'));
    for (const line of body.split('\n')) {
      const match = /^\s*(?:'([a-z0-9-]+)'|([a-z0-9]+)):\s*(\[.*\]),\s*$/.exec(line);
      if (!match) continue;
      const name = match[1] ?? match[2], shape = match[3];
      if (shapes.has(shape)) duplicates.push(`${name} = ${shapes.get(shape)}`);
      shapes.set(shape, name);
    }
    expect(shapes.size).toBeGreaterThan(100);
    expect(duplicates).toEqual([]);
  });
  it('does not repeat a glyph for a parent and its child in settings (filter and sliders differ)', () => {
    expect(source).toContain("sliders: [{d: 'M10 8h4");
    expect(source).toContain("filter: [{d: 'M21 4h-7");
  });
});
