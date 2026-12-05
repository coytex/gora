import {bridge} from '../native';

/**
 * B23 and B10 let the system rotate the screen while they are open (`setOrientationMode('sensor')`) and give it back on leaving. The native method
 * belongs to the «Превью» step of the plan; until the build has it this does nothing, and the page simply stays in portrait.
 */
type OrientationBridge = {setOrientationMode?: (mode: 'sensor' | 'app') => Promise<void>};
export function setSensorOrientation(on: boolean): void {
  try {
    const result = (bridge as unknown as OrientationBridge).setOrientationMode?.(on ? 'sensor' : 'app');
    if (result && typeof result.catch === 'function') result.catch(() => undefined);
  } catch {/* an older native layer or the browser preview */}
}
