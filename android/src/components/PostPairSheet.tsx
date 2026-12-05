import React, {useEffect, useState} from 'react';
import {markPostPairShown, postPairShown, takeJustPaired} from '../gora/post-pair';
import {Button, Sheet} from '../ui';
import {useTabs} from '../tabs';

/** The one-time sheet after the first pairing (D41 item 8). Mounted by the tabs, which exist only after a successful pairing or a reconnect. */
export function PostPairSheet() {
  const [visible, setVisible] = useState(false), tabs = useTabs();
  useEffect(() => {
    if (!takeJustPaired()) return;
    let live = true;
    void postPairShown().then(shown => {if (live && !shown) setVisible(true);});
    return () => {live = false;};
  }, []);
  const close = () => {setVisible(false); void markPostPairShown();};
  return <Sheet visible={visible} onClose={close} title="Чтобы ответы агентов приходили, когда Gora закрыта"
    subtitle="Включите уведомления: ответы и вопросы агентов придут, даже если приложение закрыто."
    footer={<>
      <Button title="Настроить уведомления" size="lg" onPress={() => {close(); tabs.openProfile();}}/>
      <Button title="Позже" variant="ghost" onPress={close}/>
    </>}><></></Sheet>;
}
