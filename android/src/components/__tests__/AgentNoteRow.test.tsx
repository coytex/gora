import React from 'react';
import renderer, {act, type ReactTestInstance} from 'react-test-renderer';
import {Text} from 'react-native';
import {AgentNoteRow} from '../AgentNoteRow';
import {agentNoteOf} from '../../gora/agent-origin';

jest.mock('../../native', () => ({Native: {haptic: jest.fn(), copyText: jest.fn(async () => true)}, errorCode: () => '', errorText: String, failureText: String}));

const note = agentNoteOf({role: 'user', text: '[Task update] "Починить вход" (t1, codex/x) is failed.\nError: сборка упала\n\nподробности здесь'})!;
const texts = (root: ReactTestInstance) => root.findAllByType(Text).map(node => [node.props.children].flat(Infinity).filter(child => typeof child === 'string').join('')).join('|');

describe('AgentNoteRow', () => {
  it('is one collapsed line (sender, summary, status) and opens the full text on a tap', () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => {tree = renderer.create(<AgentNoteRow note={note}/>);});
    expect(texts(tree.root)).toContain('Починить вход');
    expect(texts(tree.root)).toContain('сборка упала');
    expect(texts(tree.root)).toContain('Ошибка');
    expect(texts(tree.root)).not.toContain('подробности');
    act(() => {tree.root.findAll(node => node.props.accessibilityRole === 'button' && typeof node.props.onPress === 'function')[0]!.props.onPress();});
    expect(texts(tree.root)).toContain('подробности здесь');
    act(() => {tree.root.findAll(node => node.props.accessibilityRole === 'button' && typeof node.props.onPress === 'function')[0]!.props.onPress();});
    expect(texts(tree.root)).not.toContain('подробности');
  });
});
