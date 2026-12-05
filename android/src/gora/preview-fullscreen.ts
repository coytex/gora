import {createContext, useContext} from 'react';

/**
 * «На весь экран» of the preview lives in the pane, but the project's header and segment row sit above it: the pane tells the project through
 * this context, and the project hides them while the flag is on.
 */
export const PreviewFullscreenContext = createContext<(on: boolean) => void>(() => {});
export const usePreviewFullscreen = () => useContext(PreviewFullscreenContext);

/** The pill «Свернуть» fades to this opacity after FULL_FADE_MS without a touch. */
export const FULL_FADE_MS = 3000;
export const FULL_DIM = 0.35;
