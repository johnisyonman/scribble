/**
 * @format
 */

import {AppRegistry, Image} from 'react-native';
import {name as appName} from './app.json';
import App from './App';
import {PluginManager, EventType} from 'sn-plugin-lib';
import {LOG, RESTORE_BUTTON_ID} from './src/constants';
import {onScribblePenUp} from './src/logic/scribble';
import {restoreLastErase} from './src/logic/restore';

AppRegistry.registerComponent(appName, () => App);

PluginManager.init();
console.log(`${LOG} PluginManager.init() called`);

// Scribble is gesture-driven, not button-driven: it reacts to the drawing
// gesture itself. Register a PEN_UP listener (registerType 1 = normal ordering);
// the lib mutates the payload elements in place via transformElements, so each
// drawn element carries a uuid-keyed points accessor for classification.
PluginManager.registerEventListener(EventType.PEN_UP, 1, {
  onMsg: data => {
    onScribblePenUp(data);
  },
});
console.log(`${LOG} PEN_UP listener registered`);

// The direct erase isn't on the host undo stack, so offer a toolbar button that
// puts the last erase back. showType 0: no plugin UI, just the press event.
PluginManager.registerButton(1, ['NOTE'], {
  id: RESTORE_BUTTON_ID,
  name: 'Restore erase',
  icon: Image.resolveAssetSource(require('./assets/restore.png')).uri,
  showType: 0,
}).catch(e => console.error(`${LOG} registerButton failed:`, e));
PluginManager.registerButtonListener({
  onButtonPress: event => {
    if (event?.id === RESTORE_BUTTON_ID) restoreLastErase();
  },
});
