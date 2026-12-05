import {registerProjectPage, registerProjectPane} from './pages';
import {ChangesPane} from './ChangesPane';
import {PreviewPane} from './PreviewPane';
import {ProjectFiles} from './ProjectFiles';
import {TerminalScreen} from './TerminalScreen';

/** The app registers what it has built for the project screen: «Превью» (B05–B10), «Изменения» (B12–B17), «Файлы проекта» (B21–B22) and «Терминал» (B23). A segment or row of a part that is not built is not on the screen. */
export function registerProjectParts() {
  registerProjectPane('preview', PreviewPane);
  registerProjectPane('changes', ChangesPane);
  registerProjectPage('files', ProjectFiles);
  registerProjectPage('terminal', TerminalScreen);
}
registerProjectParts();
