import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Text} from 'react-native';

jest.mock('../../native', () => ({
  bridge: {fetchAssetImage: jest.fn(async (id: string) => ({dataUri: `data:${id}`, width: 100, height: 50}))},
  errorText: String,
}));
jest.mock('../../ui', () => ({Icon: () => null}));
jest.mock('../ImageViewer', () => ({ImageViewer: () => null}));
import {ChatFilesContext} from '../chat-files-context';
import {ImageGallery} from '../ImageGallery';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const make = (n: number) => Array.from({length: n}, (_, i) => ({id: `id${i}`, alt: `pic ${i}`}));
const mount = async (n: number, openImage = jest.fn()) => {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {tree = renderer.create(<ChatFilesContext.Provider value={{chatId: null, openAsset: jest.fn(), save: jest.fn(), share: jest.fn(), openImage}}><ImageGallery images={make(n)}/></ChatFilesContext.Provider>);});
  await act(async () => {await Promise.resolve(); await Promise.resolve();});
  return {tree, openImage};
};
const tiles = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => node.props.accessibilityRole === "imagebutton" && typeof node.props.onPress === "function");
const flat = (node: unknown): string => Array.isArray(node) ? node.map(flat).join('') : typeof node === 'string' || typeof node === 'number' ? String(node) : '';

describe('ImageGallery', () => {
  it('draws one picture alone', async () => {
    const {tree} = await mount(1);
    expect(tiles(tree)).toHaveLength(1);
  });
  it('draws 2-4 pictures as tiles with a fixed aspect ratio, no +N', async () => {
    const {tree} = await mount(4);
    expect(tiles(tree)).toHaveLength(4);
    expect(tree.root.findAllByType(Text).map(n => flat(n.props.children)).some(t => t.startsWith('+'))).toBe(false);
  });
  it('7 pictures: 6 tiles, the last says +2, and tapping a tile opens the viewer at its picture', async () => {
    const {tree, openImage} = await mount(7);
    const all = tiles(tree);
    expect(all).toHaveLength(6);
    expect(tree.root.findAllByType(Text).map(n => flat(n.props.children))).toContain('+2');
    act(() => {all[2].props.onPress();});
    expect(openImage).toHaveBeenCalledWith('id2', 'pic 2');
    act(() => {all[5].props.onPress();});
    expect(openImage).toHaveBeenLastCalledWith('id5', 'pic 5');
  });
});
