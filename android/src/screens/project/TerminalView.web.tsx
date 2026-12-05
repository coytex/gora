import React, {forwardRef, useEffect, useImperativeHandle, useRef} from 'react';
import {View} from 'react-native';
import type {TerminalViewHandle, TerminalViewProps} from './TerminalView';

/** Browser preview: the same page in an iframe (the preview server serves assets/terminal at /terminal), the same JSON through postMessage. */
export const TerminalView = forwardRef<TerminalViewHandle, TerminalViewProps>(function TerminalView({onMessage}, ref) {
  const frame = useRef<HTMLIFrameElement | null>(null);
  useImperativeHandle(ref, () => ({send: message => frame.current?.contentWindow?.postMessage({gora: JSON.stringify(message)}, '*')}), []);
  useEffect(() => {
    const listen = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || !event.data || typeof event.data.gora !== 'string') return;
      onMessage(event.data.gora);
    };
    globalThis.addEventListener('message', listen);
    return () => globalThis.removeEventListener('message', listen);
  }, [onMessage]);
  // The screen `term-select` pretends a long press selected a word (the preview has no touch): the app's own «Копировать» hint shows.
  useEffect(() => {
    if (new URLSearchParams(globalThis.location?.search ?? '').get('screen') !== 'term-select') return;
    const timer = setTimeout(() => onMessage(JSON.stringify({t: 'selection', text: 'http://localhost:5173/', x: 190, y: 250})), 1800);
    return () => clearTimeout(timer);
  }, [onMessage]);
  const Frame = 'iframe' as unknown as React.ElementType;
  return <View style={{flex: 1}}><Frame ref={frame} title="Экран терминала" src="/terminal/index.html" style={{border: 0, width: '100%', height: '100%', display: 'block'}}/></View>;
});
