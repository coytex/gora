/** ChatFilesProvider: pictures open in the in-app viewer up to 8 MiB, bigger ones in another app; the viewer never outlives its screen. */
import React from 'react';
import renderer, {act} from 'react-test-renderer';

const mockFetchImage = jest.fn();
const mockOpen = jest.fn();
const mockToast = jest.fn();
let mockScreenActive = true;
jest.mock('../../native', () => ({failureText: String, errorText: String, bridge: {fetchAssetImage: (...args: unknown[]) => mockFetchImage(...args), readAssetText: jest.fn()}}));
jest.mock('../../gora/files', () => ({files: {canPdf: () => true, open: (...args: unknown[]) => mockOpen(...args), saveToDevice: jest.fn(), share: jest.fn()}}));
jest.mock('../../nav', () => ({useNav: () => ({push: jest.fn(), pop: jest.fn()}), useScreenActive: () => mockScreenActive}));
jest.mock('../../ui', () => {
  const {View: V} = jest.requireActual('react-native');
  return {useToast: () => ({show: mockToast}), Button: V, Sheet: V, Icon: () => null};
});
jest.mock('../../screens/files/PdfViewer', () => ({PdfScreen: () => null}));
jest.mock('../AiMarkdown', () => ({AiMarkdown: () => null}));
jest.mock('../ImageViewer', () => ({ImageViewer: (props: {name: string}) => jest.requireActual('react').createElement('ImageViewerMock', props)}));
jest.mock('../ArtifactViewer', () => ({ArtifactViewer: (props: {info: {id: string}}) => jest.requireActual('react').createElement('ArtifactViewerMock', {id: props.info.id})}));
import {ChatFilesProvider, VIEWER_LIMIT, galleryFor} from '../ChatFiles';
import {useChatFiles} from '../chat-files-context';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
let ctx!: ReturnType<typeof useChatFiles>;
function Probe() {ctx = useChatFiles(); return null;}
const mount = async () => {let tree!: renderer.ReactTestRenderer; await act(async () => {tree = renderer.create(<ChatFilesProvider chatId="c1"><Probe/></ChatFilesProvider>);}); return tree;};
const flush = () => act(async () => {await Promise.resolve(); await Promise.resolve();});
const viewers = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'ImageViewerMock');
const png = (size: number) => ({id: 'a1', name: 'shot.png', mime: 'image/png', size});

beforeEach(() => {jest.clearAllMocks(); mockScreenActive = true; mockOpen.mockResolvedValue(true); mockFetchImage.mockResolvedValue({dataUri: 'data:image/png;base64,AA==', width: 10, height: 20});});

describe('ChatFilesProvider images', () => {
  it('opens a small picture in the in-app viewer, fetched with the 8 MiB limit', async () => {
    const tree = await mount();
    await act(async () => {ctx.openAsset(png(4000)); await flush();});
    expect(mockFetchImage).toHaveBeenCalledWith('a1', VIEWER_LIMIT);
    expect(VIEWER_LIMIT).toBe(8 * 1024 * 1024);
    expect(viewers(tree)).toHaveLength(1);
    expect(mockOpen).not.toHaveBeenCalled();
  });
  it('hands a picture above 8 MiB to another app without loading it into memory', async () => {
    const tree = await mount();
    await act(async () => {ctx.openAsset(png(12 * 1024 * 1024)); await flush();});
    expect(mockFetchImage).not.toHaveBeenCalled();
    expect(mockOpen).toHaveBeenCalledWith('asset:a1');
    expect(viewers(tree)).toHaveLength(0);
  });
  it('falls back to another app when the phone cannot decode the picture', async () => {
    mockFetchImage.mockRejectedValue(new Error('DECODE'));
    const tree = await mount();
    await act(async () => {ctx.openAsset(png(4000)); await flush();});
    expect(mockOpen).toHaveBeenCalledWith('asset:a1');
    expect(viewers(tree)).toHaveLength(0);
  });
  it('closes the viewer when its screen stops being the active one', async () => {
    const tree = await mount();
    await act(async () => {ctx.openAsset(png(4000)); await flush();});
    expect(viewers(tree)).toHaveLength(1);
    mockScreenActive = false;
    await act(async () => {tree.update(<ChatFilesProvider chatId="c1"><Probe/></ChatFilesProvider>);});
    expect(viewers(tree)).toHaveLength(0);
  });
});

describe('the pager of the chat\'s pictures (A24)', () => {
  const infos: Record<string, {id: string; name: string; mime: string; size: number}> = {
    one: {id: 'one', name: 'первая.png', mime: 'image/png', size: 100}, two: {id: 'two', name: 'отчёт.pdf', mime: 'application/pdf', size: 100},
    three: {id: 'three', name: 'третья.jpg', mime: 'image/jpeg', size: 100}, big: {id: 'big', name: 'огромная.png', mime: 'image/png', size: 12 * 1024 * 1024},
  };
  const lookup = async (id: string) => {if (!infos[id]) throw new Error('NOT_FOUND'); return infos[id];};
  it('pages through the pictures only, in transcript order, starting at the tapped one', async () => {
    const gallery = await galleryFor(['one', 'two', 'big', 'three', 'gone'], 'three', 'третья.jpg', lookup);
    expect(gallery.pages.map(page => page.id)).toEqual(['one', 'three']);
    expect(gallery.start).toBe(1);
    expect(gallery.pages[1].path).toBe('asset:three');
  });
  it('a picture that is not in the chat\'s list is a page of its own', async () => {
    const gallery = await galleryFor(['one'], 'zzz', 'вставка.png', lookup);
    expect(gallery.pages).toEqual([{id: 'zzz', name: 'вставка.png', path: 'asset:zzz'}]);
    expect(gallery.start).toBe(0);
  });
  it('the provider opens the viewer on the gallery when the chat has asset links', async () => {
    const tree = await (async () => {let t!: renderer.ReactTestRenderer; await act(async () => {t = renderer.create(<ChatFilesProvider chatId="c1" assetIds={['one']}><Probe/></ChatFilesProvider>);}); return t;})();
    await act(async () => {ctx.openImage?.('one', 'первая.png'); await flush();});
    const found = viewers(tree);
    expect(found).toHaveLength(1);
    expect((found[0].props as {gallery?: {pages: unknown[]}}).gallery?.pages).toHaveLength(1);
  });
});

describe('ChatFilesProvider artifacts', () => {
  const artifact = {id: 'art1', name: 'Продажи-v2.html', mime: 'text/html', size: 900_000, kind: 'chat-artifact'};
  const artifactViewers = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'ArtifactViewerMock');
  it('opens a published artifact in its own viewer, whatever its size, never as a text sheet or in another app', async () => {
    const tree = await mount();
    await act(async () => {ctx.openAsset(artifact); await flush();});
    expect(artifactViewers(tree)).toHaveLength(1);
    expect(mockOpen).not.toHaveBeenCalled();
  });
  it('a file of the same type that is not an artifact keeps the old way', async () => {
    const tree = await mount();
    await act(async () => {ctx.openAsset({...artifact, kind: 'chat-file', size: 900_000}); await flush();});
    expect(artifactViewers(tree)).toHaveLength(0);
  });
  it('the viewer closes when its screen stops being the active one', async () => {
    const tree = await mount();
    await act(async () => {ctx.openAsset(artifact); await flush();});
    mockScreenActive = false;
    await act(async () => {tree.update(<ChatFilesProvider chatId="c1"><Probe/></ChatFilesProvider>);});
    expect(artifactViewers(tree)).toHaveLength(0);
  });
});
