import React from 'react';
import {ActivityIndicator} from 'react-native';
import {palette} from '../../theme';
/** The small spinner that replaces a status dot while its action runs (the one place Настройки shows a spinner). */
export const Spinner = () => <ActivityIndicator size="small" color={palette.muted}/>;
