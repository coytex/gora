/** Review fix: the task chat header card opens folded even for finished tasks (it filled a 320x640 screen unfolded). */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {TaskHeaderCard} from '../TaskHeader';
import type {ProjectTask} from '../../gora/projects';

jest.mock('../../api', () => ({invalidate: jest.fn(), useResource: () => ({data: null})}));
jest.mock('../../native', () => ({call: jest.fn(), errorText: String, errorCode: () => '', rpcPath: (n: string) => n}));

const task = (patch: Partial<ProjectTask>): ProjectTask => ({id: 't', projectId: 'p', taskChatId: 'c', status: 'done', provider: 'claude-code', model: null, title: 'Задача', brief: {goal: 'Цель задачи'}, report: {summary: 'Готово'}, ...patch} as ProjectTask);
const controls = {stop: jest.fn(), retry: jest.fn(), dismiss: jest.fn()} as any;
const labels = (tree: renderer.ReactTestRenderer) => [...new Set(tree.root.findAll(n => n.props.accessibilityRole === "button").map(n => n.props.accessibilityLabel))];

describe('TaskHeaderCard', () => {
  for (const status of ['done', 'failed'] as const) it(`${status}: folded by default, unfolds on tap`, () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => {tree = renderer.create(<TaskHeaderCard task={task({status})} others={0} controls={controls} onProject={jest.fn()} onOthers={jest.fn()}/>);});
    expect(labels(tree)).toEqual(['Развернуть сведения о задаче']);
    act(() => {tree.root.findAll(n => n.props.accessibilityRole === 'button')[0].props.onPress();});
    expect(labels(tree)).toContain('К проекту');
  });
});

describe('TaskHeaderCard 2.0.0-beta.41', () => {
  const open = (tree: renderer.ReactTestRenderer) => act(() => {tree.root.findAll(n => n.props.accessibilityRole === 'button')[0].props.onPress();});
  const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(n => (n.type as unknown) === 'Text').map(n => [n.props.children].flat().join(''));
  const mount = (props: Partial<React.ComponentProps<typeof TaskHeaderCard>>) => {
    let tree!: renderer.ReactTestRenderer;
    act(() => {tree = renderer.create(<TaskHeaderCard task={task({})} others={2} controls={controls} onProject={jest.fn()} onOthers={jest.fn()} {...props}/>);});
    return tree;
  };
  it('folds again when the chat is scrolled', () => {
    const tree = mount({scrolled: 0});
    open(tree);
    expect(labels(tree)).toContain('К проекту');
    act(() => {tree.update(<TaskHeaderCard task={task({})} others={2} controls={controls} onProject={jest.fn()} onOthers={jest.fn()} scrolled={1}/>);});
    expect(labels(tree)).toEqual(['Развернуть сведения о задаче']);
  });
  it('«Итог» is shown unless it is the chat’s last message', () => {
    const shown = mount({lastAnswer: 'Совсем другой текст сообщения'});
    open(shown);
    expect(texts(shown)).toContain('Итог');
    const hidden = mount({lastAnswer: '**Готово**'});
    open(hidden);
    expect(texts(hidden)).not.toContain('Итог');
  });
});
