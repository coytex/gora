import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {ApiError} from '../gora/contracts/errors';

const mockRequest = jest.fn();
const mockCrm = {request: (...args: unknown[]) => mockRequest(...args), getCache: async () => null, setCache: async () => true};
jest.mock('../native', () => ({
  AccountContext: require('react').createContext('acc'),
  errorCode: (error: {code?: string}) => error?.code ?? 'RPC_ERROR',
  errorText: (error: {code?: string}) => `text:${error?.code ?? 'RPC_ERROR'}`,
  useCrm: () => mockCrm,
}));
import {forgetResponses, useResource, type Resource} from '../api';
import {accessState, canWrite, resetAccess} from '../gora/device-access';

let latest: Resource<string[]> | null = null;
function Probe({path}: {path: string}) {latest = useResource<string[]>(path, {cache: false}); return null;}
const mounted: renderer.ReactTestRenderer[] = [];
const mount = async (path = 'chats.list') => {await act(async () => {mounted.push(renderer.create(<Probe path={path}/>));});};
beforeEach(() => {mockRequest.mockReset(); forgetResponses(); resetAccess(); latest = null;});
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();});});

describe('useResource and a role refusal (N1: the 403 does not tear the session down)', () => {
  it('a refused read becomes `forbidden` with the area, no retry text and no stale data', async () => {
    mockRequest.mockRejectedValue(new ApiError('DEVICE_ROLE_FORBIDDEN', 'chats.list', 'area=chats;reason=area;role=viewer'));
    await mount();
    expect(latest!.forbidden).toEqual({area: 'chats', reason: 'area', role: 'viewer'});
    expect(latest!.code).toBe('DEVICE_ROLE_FORBIDDEN');
    expect(latest!.status).toBe(403);
    expect(latest!.data).toBeNull();
    expect(latest!.loading).toBe(false);
  });
  it('the refusal teaches useDeviceAccess the role of this phone', async () => {
    mockRequest.mockRejectedValue(new ApiError('DEVICE_ROLE_FORBIDDEN', 'chats.list', 'area=settings;reason=area;role=viewer'));
    await mount();
    expect(accessState()).toMatchObject({known: true, source: 'refusal'});
    expect(canWrite('chats')).toBe(false);
  });
  it('an ordinary failure is not a refusal and keeps its code', async () => {
    mockRequest.mockRejectedValue(new ApiError('NETWORK_UNCERTAIN', 'chats.list'));
    await mount();
    expect(latest!.forbidden).toBeNull();
    expect(latest!.code).toBe('NETWORK_UNCERTAIN');
    expect(accessState().known).toBe(false);
  });
  it('a later good answer clears the refusal', async () => {
    mockRequest.mockRejectedValueOnce(new ApiError('DEVICE_ROLE_FORBIDDEN', 'chats.list', 'area=chats;reason=area;role=viewer'));
    await mount();
    expect(latest!.forbidden).not.toBeNull();
    mockRequest.mockResolvedValue(['a']);
    await act(async () => {await latest!.reload();});
    expect(latest!.forbidden).toBeNull();
    expect(latest!.data).toEqual(['a']);
    expect(latest!.code).toBe('');
  });
});
