import type {AlertButton,AlertOptions} from 'react-native';
import * as RNW from 'react-native-web';
export * from 'react-native-web';

/** All visuals come from RN Web; these Android-only APIs affect fixtures only. */
export const PermissionsAndroid={
  PERMISSIONS:{RECORD_AUDIO:'android.permission.RECORD_AUDIO',POST_NOTIFICATIONS:'android.permission.POST_NOTIFICATIONS',BLUETOOTH_CONNECT:'android.permission.BLUETOOTH_CONNECT'},
  RESULTS:{GRANTED:'granted',DENIED:'denied',NEVER_ASK_AGAIN:'never_ask_again'},
  request:async(_permission:string)=>'granted',
  requestMultiple:async(permissions:string[])=>Object.fromEntries(permissions.map(name=>[name,'granted'])),
  check:async(_permission:string)=>true,
};
export const Alert={
  alert(title:string,message?:string,buttons?:AlertButton[],_options?:AlertOptions){
    globalThis.dispatchEvent(new CustomEvent('crm-preview-alert',{detail:{title,message,buttons}}));
  },
};
/** react-native-web has no hardware back button. */
export const BackHandler={addEventListener:(_event:string,_handler:()=>boolean)=>({remove(){}}),removeEventListener(){},exitApp(){}};

/** `?font=1.5` pretends the system font size is 150%: components that switch layout under a large font (rows with two lines, the pill reduced to the mark and the number) follow it. */
const fontScale=Number(new URLSearchParams(globalThis.location?.search??'').get('font'))||1;
export const PixelRatio={...RNW.PixelRatio,getFontScale:()=>fontScale};

/** The updater of the app is Android only: the pages of its states (`updates-*`, `about-*`) pretend to run on Android, the rest of the preview stays as it was. */
const screenId=new URLSearchParams(globalThis.location?.search??'').get('screen')??'';
export const Platform={...RNW.Platform,OS:/^(updates|about|settings-about)/.test(screenId)?'android' as const:RNW.Platform.OS};
