import React, {useEffect, useRef, useState} from 'react';
import {registerBack} from '../gora/back';
import {ActionSheet} from './Sheet';

/**
 * «Назад с изменениями спрашивает один раз»: a page with a «Сохранить» in its header (D14-E, D21-L, D04-F) asks «Сохранить изменения?»
 * with «Сохранить» / «Не сохранять» when it is left dirty by the arrow, the edge swipe or the system Back. `leave` is what the arrow does,
 * `sheet` is rendered once by the page.
 */
export function useLeaveGuard({dirty, pop, save, discard}: {dirty: boolean; pop: () => void; save: () => void; discard?: () => void}) {
  const [ask, setAsk] = useState(false);
  const leave = () => {if (dirty) setAsk(true); else pop();};
  const ref = useRef(leave); ref.current = leave;
  useEffect(() => (dirty ? registerBack('segment', () => {ref.current(); return true;}) : undefined), [dirty]);
  const sheet = <ActionSheet visible={ask} onClose={() => setAsk(false)} title="Сохранить изменения?" actions={[
    {label: 'Сохранить', icon: 'check', onPress: save},
    {label: 'Не сохранять', icon: 'close', onPress: () => {discard?.(); pop();}},
  ]}/>;
  return {leave, sheet};
}
