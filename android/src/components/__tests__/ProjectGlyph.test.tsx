import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {ProjectGlyph} from '../ProjectGlyph';
import {projectGlyph} from '../../gora/project-glyph';

describe('ProjectGlyph', () => {
  it('draws the background and every shape of the project glyph, and hides itself from screen readers', () => {
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {tree = TestRenderer.create(<ProjectGlyph seed="gora" size={28}/>);});
    const glyph = projectGlyph('gora');
    const json = JSON.stringify(tree.toJSON());
    const argb = (hex: string) => String(0xff000000 + parseInt(hex.slice(1), 16));
    expect(json).toContain(argb(glyph.background));
    for (const shape of glyph.shapes) expect(json).toContain(argb(shape.fill));
    expect((json.match(/RNSVG(Path|Circle)/g) ?? []).length).toBe(glyph.shapes.length);
    expect(json).toContain('"importantForAccessibility":"no-hide-descendants"');
  });

  it('is the same icon for the same seed and another one for another seed', () => {
    const draw = (seed: string) => {let tree!: TestRenderer.ReactTestRenderer; act(() => {tree = TestRenderer.create(<ProjectGlyph seed={seed}/>);}); return JSON.stringify(tree.toJSON());};
    expect(draw('a')).toBe(draw('a'));
    expect(draw('a')).not.toBe(draw('b'));
  });
});
