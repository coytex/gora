import React from 'react';
import {Button} from '../ui-base';
import {StateView} from './StateView';

/**
 * A render error in one screen must not take the whole app down. Without a boundary React 19 unmounts the entire tree and a release
 * build shows a blank window or closes (the owner's «вылетает»). Each pushed screen and each tab root sits in one: the rest of the
 * app stays alive, the failed screen offers «Повторить» (remounts it) and, for a pushed screen, «Назад».
 * The error is written with console.error (logcat tag ReactNativeJS), never into the UI.
 */
type Props = {children: React.ReactNode; scope?: 'app' | 'screen'; onBack?: () => void; onError?: (error: unknown) => void};
type State = {error: unknown; attempt: number; failed: boolean};

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = {error: null, attempt: 0, failed: false};
  static getDerivedStateFromError(error: unknown): Partial<State> {return {error, failed: true};}
  componentDidCatch(error: unknown) {
    try {console.error(`ErrorBoundary(${this.props.scope ?? 'screen'}):`, error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ''}` : String(error));} catch {/* logging must not throw */}
    try {this.props.onError?.(error);} catch {/* ignore */}
  }
  private retry = () => this.setState(prev => ({error: null, failed: false, attempt: prev.attempt + 1}));
  render() {
    if (!this.state.failed) return <React.Fragment key={this.state.attempt}>{this.props.children}</React.Fragment>;
    const app = this.props.scope === 'app';
    return <StateView icon="alert" title={app ? 'Gora не смогла открыться' : 'Этот экран не открылся'}
      detail={app ? 'Что-то пошло не так. Ваши данные на сервере целы.' : 'Остальное приложение работает.'}
      action={<>
        <Button title={app ? 'Открыть заново' : 'Повторить'} variant="secondary" onPress={this.retry}/>
        {this.props.onBack && !app ? <Button title="Назад" variant="secondary" onPress={this.props.onBack}/> : null}
      </>}/>;
  }
}
