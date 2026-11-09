import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { YoutubeUpload } from '../components/YoutubeUpload';
import { Alert } from 'react-native';
jest.mock('react-native', () => ({
  View: 'View', Text: 'Text', TouchableOpacity: 'TouchableOpacity', TextInput: 'TextInput',
  Alert: { alert: jest.fn() }, Linking: { openURL: jest.fn() },
}));
const mockQueue = jest.fn();
const mockInvalidate = jest.fn();
let mockJobs: any[] = [];
let mockJobsError: any;
const mockProbe = jest.fn();
jest.mock('@workspace/api-client-react', () => ({
  useGetGameYoutubeUploads: () => ({ data: mockJobs, error: mockJobsError, isError: Boolean(mockJobsError) }),
  getGameYoutubeUploads: (...args: any[]) => mockProbe(...args),
  useQueueGameYoutubeUpload: () => ({ mutateAsync: mockQueue, isPending: false }),
  getGetGameYoutubeUploadsQueryKey: (id: number) => ['youtube', id],
}));
jest.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: mockInvalidate }) }));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/hooks/useColors', () => ({ useColors: () => ({ text: 'white', primary: 'orange', border: 'gray' }) }));
describe('native background YouTube controls', () => {
  beforeEach(() => {
    mockJobs = [];
    mockJobsError = undefined;
    mockProbe.mockReset().mockResolvedValue([]);
    jest.mocked(Alert.alert).mockClear();
    mockQueue.mockReset().mockResolvedValue({ status: 'queued' });
    mockInvalidate.mockReset().mockResolvedValue(undefined);
  });
  it.each(['highlight', 'lowlight', 'film'] as const)('warns before uploading and queues the %s source', async kind => {
    let tree: renderer.ReactTestRenderer;
    act(() => { tree = renderer.create(<YoutubeUpload gameId={12} kind={kind} />); });
    act(() => { tree.root.findByProps({ testID: `youtube-${kind}` }).props.onPress(); });
    expect(JSON.stringify(tree!.toJSON())).toContain('15 minutes');
    expect(JSON.stringify(tree!.toJSON())).toContain('phone-verified');
    await act(async () => { tree.root.findByProps({ testID: `youtube-submit-${kind}` }).props.onPress(); });
    expect(mockQueue).toHaveBeenCalledWith({ gameId: 12, mediaKind: kind, data: expect.objectContaining({ privacyStatus: 'unlisted' }) });
    expect(mockInvalidate).toHaveBeenCalledWith({ queryKey: ['youtube', 12] });
    act(() => tree.unmount());
  });
  it('shows server progress after remounting, then the persisted final link', () => {
    mockJobs = [{ kind: 'lowlight', status: 'uploading', progress: 47 }];
    let tree: renderer.ReactTestRenderer;
    act(() => { tree = renderer.create(<YoutubeUpload gameId={12} kind="lowlight" />); });
    expect(JSON.stringify(tree!.toJSON())).toContain('47');
    expect(tree!.root.findByProps({ testID: 'youtube-lowlight' }).props.disabled).toBe(true);
    act(() => tree.unmount());
    mockJobs = [{ kind: 'lowlight', status: 'complete', progress: 100, youtubeUrl: 'https://www.youtube.com/watch?v=test' }];
    act(() => { tree = renderer.create(<YoutubeUpload gameId={12} kind="lowlight" />); });
    expect(JSON.stringify(tree!.toJSON())).toContain('Watch on YouTube');
    act(() => tree.unmount());
  });
  it('disables upload with a helpful message if the status route is missing', () => {
    mockJobsError = { status: 404 };
    let tree: renderer.ReactTestRenderer;
    act(() => { tree = renderer.create(<YoutubeUpload gameId={12} kind="film" />); });
    expect(tree!.root.findByProps({ testID: 'youtube-film' }).props.disabled).toBe(true);
    expect(JSON.stringify(tree!.toJSON())).toContain('not available on this server');
    expect(mockQueue).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });
  it('never starts the old synchronous upload if the pre-submit probe returns 404', async () => {
    mockProbe.mockRejectedValue({ status: 404 });
    let tree: renderer.ReactTestRenderer;
    act(() => { tree = renderer.create(<YoutubeUpload gameId={12} kind="highlight" />); });
    act(() => tree!.root.findByProps({ testID: 'youtube-highlight' }).props.onPress());
    await act(async () => { await tree!.root.findByProps({ testID: 'youtube-submit-highlight' }).props.onPress(); });
    expect(mockQueue).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith('YouTube upload unavailable', expect.stringContaining('video is safe'));
    act(() => tree.unmount());
  });
});
