import {Linking} from 'react-native';
import {parsePort} from './conversation';

/**
 * A link to `localhost:N` in a chat is a port on the server. The conversation on top registers what to do with it (open the project's
 * preview, or ask which project); with no handler (or a link that is not a port) it opens like any link, outside the app.
 */
type Handler = (port: number) => void;
let handler: Handler | null = null;
export const setPortHandler = (next: Handler | null) => {handler = next;};
export function openLink(url: string): void {
  const port = parsePort(url);
  if (port !== null && handler) {handler(port); return;}
  void Linking.openURL(url).catch(() => {});
}
