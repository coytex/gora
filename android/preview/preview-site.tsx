/// <reference lib="dom" />
import React, {forwardRef, useEffect, useImperativeHandle, useRef, useState} from 'react';
import type {SiteWebHandle, SiteWebProps} from '../src/components/PreviewWebView';
import {isProxyUrl} from '../src/gora/preview';
import {previewCase} from './preview-fixtures';

/**
 * The browser fixture of the WebView of «Превью»: an iframe with a made-up page of a made-up site (links, a form, a long page), so the pane,
 * its address bar, sizes and states can be looked at without a phone. Replaces `src/components/PreviewWebView.tsx` in this preview only.
 */
const screenId = new URLSearchParams(globalThis.location?.search ?? '').get('screen') ?? '';
const page = (path: string, ua: string | null | undefined) => `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>
body{font:15px/1.5 system-ui,sans-serif;margin:0;color:#09090b;background:#fff}header{display:flex;gap:16px;align-items:center;padding:14px 18px;border-bottom:1px solid #e4e4e7}
header b{font-size:17px}a{color:#0034ff;text-decoration:none}main{padding:18px;max-width:720px}h1{font:700 26px/1.2 serif;margin:8px 0 10px}.card{border:1px solid #e4e4e7;border-radius:10px;padding:14px;margin:12px 0}
input{font:inherit;padding:10px;border:1px solid #d4d4d8;border-radius:8px;width:100%;box-sizing:border-box}button{font:inherit;padding:10px 16px;border:0;border-radius:8px;background:#0034ff;color:#fff;margin-top:10px}small{color:#71717a}</style>
<header><b>Студия «Север»</b><a href="/">Главная</a><a href="/pricing">Тарифы</a><a href="/contacts">Контакты</a></header>
<main><h1>${path === '/' ? 'Сайт студии' : path === '/pricing' ? 'Тарифы' : path === '/contacts' ? 'Контакты' : 'Страница ' + path}</h1>
<p>Путь: <code>${path}</code>${ua ? ' · окно: ' + (ua.includes('Tablet') ? 'планшет' : 'ноутбук') : ''}</p>
${path === '/contacts' ? '<div class="card"><label>Ваше имя<input placeholder="Анна"></label><button>Отправить</button></div>' : '<div class="card"><b>Дизайн сайтов</b><p>Делаем спокойные страницы, которые легко читать.</p></div><div class="card"><b>Поддержка</b><p>Отвечаем в течение дня.</p></div>'}
<p><a href="https://example.com/docs">Документация (другой сайт)</a></p>${Array.from({length: 8}, (_v, n) => `<div class="card"><small>Раздел ${n + 1}</small><p>Текст раздела, чтобы страница была длиннее экрана.</p></div>`).join('')}</main>
<script>document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a');if(a){e.preventDefault();parent.postMessage({gora:'nav',href:a.getAttribute('href')},'*');}});</script>`;

export const PreviewWebView = forwardRef<SiteWebHandle, SiteWebProps>(function PreviewWebView({base, initialUrl, userAgent, onState, onProblem, onExternal, onSockets}, ref) {
  const [stack, setStack] = useState<string[]>([initialUrl]), [round, setRound] = useState(0), frame = useRef<HTMLIFrameElement>(null);
  const url = stack[stack.length - 1], origin = new URL(initialUrl).origin;
  const path = (() => {try {const parsed = new URL(url); return parsed.pathname + parsed.search;} catch {return '/';}})();
  const go = (next: string) => setStack(previous => previous[previous.length - 1] === next ? previous : [...previous, next]);
  useImperativeHandle(ref, () => ({goBack: () => setStack(previous => previous.length > 1 ? previous.slice(0, -1) : previous), reload: () => setRound(value => value + 1), load: go, clearCache: () => {}, stop: () => {}}), []);
  useEffect(() => {onState({url, canGoBack: stack.length > 1, loading: false});}, [url, stack.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {onSockets(1);}, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {if (previewCase(screenId).problem) onProblem({kind: 'status', status: 502});}, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.data?.gora !== 'nav') return;
      const href = String(event.data.href ?? '');
      const target = href.startsWith('/') ? origin + href : href;
      if (target.startsWith(origin) || isProxyUrl(target, base)) go(target); else onExternal(target);
    };
    globalThis.addEventListener('message', receive);
    return () => globalThis.removeEventListener('message', receive);
  }, [origin, base, onExternal]);
  return <div style={{position: 'absolute', inset: 0}}><iframe ref={frame} key={round} title="Сайт проекта" srcDoc={page(path, userAgent)} style={{border: 0, width: '100%', height: '100%', background: '#fff', display: 'block'}}/></div>;
});
export default PreviewWebView;
