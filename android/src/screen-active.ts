import {createContext, useContext} from 'react';

/** True for the screen that is the visible top of the selected tab; false for screens below another one and for hidden tabs. */
export const ActiveContext = createContext(true);
export function useScreenActive() {return useContext(ActiveContext);}
