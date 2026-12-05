/**
 * Composer attachments (phone side of contract C2): a picked photo or document is uploaded at full size into <project>/Входящие/<chat>/,
 * the chip shows progress, a failure can be retried, and the message carries the desktop's `@[file:<n>|<server path>]` token.
 */
import React from 'react';
import renderer, {act} from 'react-test-renderer';
import type {Upload} from '../files';

let uploadListener: ((row: Upload) => void) | null = null;
const mockPick = jest.fn();
const mockUpload = jest.fn(async (..._args: unknown[]) => {});
const mockRetry = jest.fn(async (..._args: unknown[]) => {});
const mockCancel = jest.fn(async (..._args: unknown[]) => {});
const mockForget = jest.fn(async (..._args: unknown[]) => {});
const mockUploads = jest.fn(async (): Promise<Upload[]> => []);
const mockMkdirp = jest.fn(async (..._args: unknown[]) => ({}));
const mockCall = jest.fn(async () => [{id: 'p1', path: '/srv/files/workspaces/app'}]);
jest.mock('../../native', () => ({call: (...args: unknown[]) => (mockCall as jest.Mock)(...args)}));
jest.mock('../files', () => ({
  CAMERA_DENIED: 'нет камеры', cameraAllowed: async () => true,
  files: {available: () => true, pick: (...args: unknown[]) => mockPick(...args), upload: (...args: unknown[]) => mockUpload(...args), uploads: () => mockUploads(), retry: (id: string) => mockRetry(id), cancel: (id: string) => mockCancel(id),
    forget: (ids: string[]) => mockForget(ids), releasePicks: async () => {}, onUpload: (listener: (row: Upload) => void) => {uploadListener = listener; return () => {uploadListener = null;};}},
  fm: {absolutePath: async (path: string) => ({path: path === 'workspaces' ? '/srv/files/workspaces' : `/srv/files/${path}`}), mkdirp: (...args: unknown[]) => mockMkdirp(...args)},
}));
import {applyUploadRow, uploadErrorText, useAttachments, withAttachments} from '../attachments';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
let api!: ReturnType<typeof useAttachments>;
const errors: string[] = [];
function Probe() {
  api = useAttachments({chatId: 'chat-1', projectId: 'p1'}, text => errors.push(text));
  return null;
}
const row = (over: Partial<Upload>): Upload => ({id: 'pk1', name: 'shot.png', dir: '', size: 1000, sent: 0, state: 'uploading', ...over});
const mount = async () => {await act(async () => {renderer.create(<Probe/>);});};

beforeEach(() => {jest.clearAllMocks(); mockUploads.mockResolvedValue([]); errors.length = 0; mockPick.mockResolvedValue([{id: 'pk1', name: 'shot.png', size: 1000, mime: 'image/png'}]);});

describe('attach flow', () => {
  it('uploads a pick at full size into the chat inbox and ends up as a token in the message', async () => {
    await mount();
    await act(async () => {await api.add('gallery');});
    expect(mockMkdirp).toHaveBeenCalledWith('workspaces', 'app/Входящие/chat-1');
    expect(mockUpload).toHaveBeenCalledWith('workspaces/app/Входящие/chat-1', ['pk1']);
    expect(api.items[0]).toMatchObject({name: 'shot.png', state: 'uploading'});
    await act(async () => {uploadListener!(row({sent: 500}));});
    expect(api.items[0]).toMatchObject({state: 'uploading', sent: 500});
    await act(async () => {uploadListener!(row({state: 'done', sent: 1000, entry: {name: 'shot.png', path: 'workspaces/app/Входящие/chat-1/shot.png', kind: 'file', size: 1000, mtimeMs: 1, mime: null}}));});
    expect(api.items[0]).toMatchObject({state: 'done', path: '/srv/files/workspaces/app/Входящие/chat-1/shot.png'});
    expect(withAttachments('смотри', api.items)).toBe('смотри\n\n@[file:1|/srv/files/workspaces/app/Входящие/chat-1/shot.png]');
  });
  it('keeps a failed upload on its chip, retries it and removes it', async () => {
    await mount();
    await act(async () => {await api.add('files');});
    await act(async () => {uploadListener!(row({state: 'failed', sent: 300, error: 'Связь прервалась'}));});
    expect(api.items[0]).toMatchObject({state: 'failed', error: 'Связь прервалась'});
    await act(async () => {api.retry('pk1');});
    expect(mockRetry).toHaveBeenCalledWith('pk1');
    expect(api.items[0].state).toBe('uploading');
    await act(async () => {api.remove('pk1');});
    expect(api.items).toHaveLength(0);
    expect(mockCancel).toHaveBeenCalledWith('pk1');
  });
  it('names a file that already lies on the server without uploading it', async () => {
    await mount();
    await act(async () => {await api.addServerFile('library/Документы/Договор.pdf', 'Договор.pdf', 2048);});
    expect(mockUpload).not.toHaveBeenCalled();
    expect(withAttachments('', api.items)).toBe('@[file:1|/srv/files/library/Документы/Договор.pdf]');
  });
  it('does nothing when the picker is cancelled and says so when the inbox cannot be prepared', async () => {
    await mount();
    mockPick.mockResolvedValueOnce([]);
    await act(async () => {await api.add('camera');});
    expect(api.items).toHaveLength(0);
    mockMkdirp.mockRejectedValueOnce(new Error('FORBIDDEN'));
    await act(async () => {await api.add('gallery');});
    expect(api.items[0]).toMatchObject({state: 'failed', error: 'Не удалось подготовить папку «Входящие»'});
  });
  it('addresses upload, retry, cancel and forget with the id of the pick, which is also the id of the native job', async () => {
    mockPick.mockResolvedValue([{id: 'pick-A', name: 'a.txt', size: 10, mime: 'text/plain'}, {id: 'pick-B', name: 'b.png', size: 20, mime: 'image/png'}]);
    await mount();
    await act(async () => {await api.add('files');});
    expect(mockUpload).toHaveBeenCalledWith(expect.any(String), ['pick-A', 'pick-B']);
    // the native job events carry the pick id: both chips reach «готово» and sending is enabled
    const entry = (name: string) => ({name, path: `workspaces/app/Входящие/chat-1/${name}`, kind: 'file' as const, size: 10, mtimeMs: 1, mime: null});
    await act(async () => {uploadListener!(row({id: 'pick-A', name: 'a.txt', state: 'done', sent: 10, size: 10, entry: entry('a.txt')}));});
    await act(async () => {uploadListener!(row({id: 'pick-B', name: 'b.png', state: 'done', sent: 20, size: 20, entry: entry('b.png')}));});
    expect(api.items.map(item => item.state)).toEqual(['done', 'done']);
    expect(attachmentsReadyOf(api.items)).toBe(true);
    await act(async () => {api.remove('pick-A');});
    expect(mockForget).toHaveBeenCalledWith(['pick-A']);
  });
  it('shows a failed upload as a failed chip with a Russian reason, not an endless «uploading»', async () => {
    await mount();
    await act(async () => {await api.add('files');});
    await act(async () => {uploadListener!(row({state: 'failed', sent: 0, error: 'HTTP_404'}));});
    expect(api.items[0].state).toBe('failed');
    expect(api.items[0].error).toBe(uploadErrorText('HTTP_404'));
    expect(api.items[0].error).toMatch(/[А-Яа-я]/u);
    expect(attachmentsReadyOf(api.items)).toBe(false);
  });
  it('recovers a finished job whose event was missed from the native queue, so the chip does not hang', async () => {
    mockUploads.mockResolvedValue([row({state: 'done', sent: 1000, entry: {name: 'shot.png', path: 'workspaces/app/Входящие/chat-1/shot.png', kind: 'file', size: 1000, mtimeMs: 1, mime: null}})]);
    await mount();
    await act(async () => {await api.add('gallery');});
    await act(async () => {await Promise.resolve(); await Promise.resolve();});
    expect(api.items[0]).toMatchObject({state: 'done', path: '/srv/files/workspaces/app/Входящие/chat-1/shot.png'});
  });
  it('recovers a failed job from the native queue too', async () => {
    mockUploads.mockResolvedValue([row({state: 'failed', error: 'UPLOAD_FAILED'})]);
    await mount();
    await act(async () => {await api.add('gallery');});
    await act(async () => {await Promise.resolve(); await Promise.resolve();});
    expect(api.items[0]).toMatchObject({state: 'failed', error: uploadErrorText('UPLOAD_FAILED')});
  });
  it('turns native upload codes into Russian chip texts', () => {
    expect(uploadErrorText(undefined)).toBe('Не удалось загрузить');
    expect(uploadErrorText('Связь прервалась')).toBe('Связь прервалась');
    expect(uploadErrorText('UPLOAD_INTERRUPTED')).toContain('Повторить');
    expect(uploadErrorText('HTTP_503')).toContain('Сервер');
    expect(uploadErrorText('FILE_SOURCE_UNAVAILABLE')).toBe('Файл недоступен');
    expect(applyUploadRow([{id: 'x', name: 'n', size: 1, mime: '', state: 'uploading', sent: 0, path: null, error: null}], {id: 'x', state: 'cancelled', sent: 0, size: 1, error: null})[0].error).toContain('Не удалось');
  });
});
const attachmentsReadyOf = (items: Parameters<typeof withAttachments>[1]) => !items.some(item => item.state === 'uploading') && !items.some(item => item.state === 'failed');

describe('an upload that cannot succeed again', () => {
  it('marks the chip not retryable and puts the details in a toast', async () => {
    await mount();
    await act(async () => {await api.add('files');});
    await act(async () => {uploadListener!(row({state: 'failed', sent: 0, error: 'FILE_SOURCE_UNAVAILABLE'}));});
    expect(api.items[0]).toMatchObject({state: 'failed', error: 'Файл недоступен', retryable: false});
    expect(errors.join(' ')).toContain('Уберите его и выберите заново');
  });
  it('keeps «Повторить» for an ordinary failure', async () => {
    await mount();
    await act(async () => {await api.add('files');});
    await act(async () => {uploadListener!(row({state: 'failed', sent: 0, error: 'HTTP_503'}));});
    expect(api.items[0].retryable).toBe(true);
    expect(errors).toHaveLength(0);
  });
});
