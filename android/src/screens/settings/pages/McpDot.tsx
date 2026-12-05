import React from 'react';
import {View} from 'react-native';
import {palette} from '../../../theme';
import type {StatusView} from '../../../gora/settings/mcp';

/** The status dot of a row: solid for a decided state, hollow while nobody knows; the word beside it says the same. */
export function McpDot({view, size = 10}: {view: StatusView; size?: number}) {
  const color = view.tone === 'success' ? palette.success : view.tone === 'warning' ? palette.warning : view.tone === 'danger' ? palette.danger : palette.muted;
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{width: size, height: size, borderRadius: size / 2, ...(view.solid ? {backgroundColor: color} : {borderWidth: 1.5, borderColor: color})}}/>;
}
