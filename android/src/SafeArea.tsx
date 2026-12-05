import React from 'react';
import {View,type ViewProps} from 'react-native';
/** MainActivity applies real system-bar/cutout insets to the React root on Android. */
export function SafeAreaProvider({children}:{children:React.ReactNode}){return <>{children}</>;}
export function SafeAreaView({edges:_,...props}:ViewProps&{edges?:string[]}){return <View {...props}/>;}
