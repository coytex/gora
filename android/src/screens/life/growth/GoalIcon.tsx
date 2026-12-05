import React from 'react';
import {Text, View} from 'react-native';
import {Icon} from '../../../icons';
import {goalColor} from '../../../gora/goals';
import {palette} from '../../../theme';

/**
 * The round mark of a goal: the owner's emoji (his data, ОП-2) or a muted flag. A colour the owner picked tints the disc; without one the
 * disc is the quiet neutral, never a coloured tile.
 */
export function GoalIcon({emoji, color, size = 40}: {emoji: string | null | undefined; color?: string | null; size?: number}) {
  const own = color ? goalColor(color) : null;
  return <View style={{width: size, height: size, borderRadius: size / 2, backgroundColor: own ? own + '26' : palette.surfaceAlt, alignItems: 'center', justifyContent: 'center'}}>
    {emoji ? <Text style={{fontSize: size * .5}}>{emoji}</Text> : <Icon name="flag" size={Math.round(size * .5)} color={own ?? palette.muted} strokeWidth={1.7}/>}
  </View>;
}
