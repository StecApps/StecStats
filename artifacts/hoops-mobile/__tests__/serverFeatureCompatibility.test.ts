import { getGameYoutubeUploads } from '@workspace/api-client-react';
import { isMissingServerFeature, requireYoutubeBackgroundUploads } from '../lib/serverFeatureCompatibility';
jest.mock('@workspace/api-client-react', () => ({ getGameYoutubeUploads: jest.fn() }));

describe('unpublished server feature compatibility', () => {
  beforeEach(() => jest.resetAllMocks());
  it.each([404, 405, 501])('recognizes unsupported status %s without assuming an auth failure', async status => {
    expect(isMissingServerFeature({ status })).toBe(true);
    jest.mocked(getGameYoutubeUploads).mockRejectedValue({ status });
    await expect(requireYoutubeBackgroundUploads(12)).rejects.toThrow('not available on this server');
  });
  it.each([401, 403, 429, 500, 503])('keeps auth, quota and temporary errors distinct (%s)', async status => {
    const error = { status };
    expect(isMissingServerFeature(error)).toBe(false);
    jest.mocked(getGameYoutubeUploads).mockRejectedValue(error);
    await expect(requireYoutubeBackgroundUploads(12)).rejects.toBe(error);
  });
  it('allows the new queue when the status endpoint answers', async () => {
    jest.mocked(getGameYoutubeUploads).mockResolvedValue([]);
    await expect(requireYoutubeBackgroundUploads(12)).resolves.toBeUndefined();
    expect(getGameYoutubeUploads).toHaveBeenCalledWith(12);
  });
});
