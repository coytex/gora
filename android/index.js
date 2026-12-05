/**
 * @format
 */

import { AppRegistry } from 'react-native';
import App from './App';
import { AssistantRoot } from './src/assistant/AssistantOverlay';
import { ShareRoot } from './src/screens/files/ShareTarget';
import { name as appName } from './app.json';

AppRegistry.registerComponent(appName, () => App);
// 2.0.0-beta.2: the system assistant overlay (AssistantActivity).
AppRegistry.registerComponent('GoraAssistant', () => AssistantRoot);
// 2.0.0-beta.4: «Отправить в Гору» (ShareActivity).
AppRegistry.registerComponent('GoraShare', () => ShareRoot);
