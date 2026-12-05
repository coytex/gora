import React from 'react';
import {View} from 'react-native';
import Svg, {Circle, Path, Rect} from 'react-native-svg';
import {GLYPH_BOX, GLYPH_CORNER, projectGlyph} from '../gora/project-glyph';

/** A project's generated mark: abstract shapes on a rounded square, the same icon the desktop draws for the same project id. */
export const ProjectGlyph = React.memo(function ProjectGlyph({seed, size = 40}: {seed: string; size?: number}) {
  const glyph = projectGlyph(seed);
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{width: size, height: size, borderRadius: size * GLYPH_CORNER / 100, overflow: 'hidden'}}>
    <Svg width={size} height={size} viewBox={`0 0 ${GLYPH_BOX} ${GLYPH_BOX}`}>
      <Rect width={GLYPH_BOX} height={GLYPH_BOX} fill={glyph.background}/>
      {glyph.shapes.map((shape, index) => shape.kind === 'circle'
        ? <Circle key={index} cx={shape.cx} cy={shape.cy} r={shape.r} fill={shape.fill}/>
        : <Path key={index} d={shape.d} fill={shape.fill}/>)}
    </Svg>
  </View>;
});
