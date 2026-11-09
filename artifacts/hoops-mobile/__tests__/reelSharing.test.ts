import { Share } from 'react-native';
import { getPublicReelUrl, sharePublicReel } from '../lib/reelSharing';
jest.mock('react-native', () => ({ Share: { share: jest.fn().mockResolvedValue({}) } }));
describe('native reel share parity', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
      shareToken: 'public-token', videoUrl: 'https://storage.example/lowlight.mp4',
    }) });
  });
  it.each(['highlight', 'lowlight'] as const)('shares the public %s link using the native sheet', async kind => {
    await sharePublicReel(7, kind, async () => 'jwt');
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/games/7/share-token'), {
      method: 'POST', headers: { Authorization: 'Bearer jwt' },
    });
    expect(Share.share).toHaveBeenCalledWith(expect.objectContaining({
      url: expect.stringContaining(`/${kind}/public-token`),
      message: expect.stringContaining(`/${kind}/public-token`),
    }));
  });
  it('does not create or share a link without authentication', async () => {
    await expect(getPublicReelUrl(7, 'lowlight', async () => null)).rejects.toThrow('session expired');
    expect(fetch).not.toHaveBeenCalled();
    expect(Share.share).not.toHaveBeenCalled();
  });
  it('surfaces a token-generation failure instead of sharing an invalid URL', async () => {
    (fetch as jest.Mock).mockResolvedValue({ ok: false });
    await expect(sharePublicReel(7, 'lowlight', async () => 'jwt')).rejects.toThrow('share link');
    expect(Share.share).not.toHaveBeenCalled();
  });
  it.each([404, 405, 501])('does not share a broken lowlight link when the server returns %s', async status => {
    (fetch as jest.Mock)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ shareToken: 'public-token' }) })
      .mockResolvedValueOnce({ ok: false, status });
    await expect(sharePublicReel(7, 'lowlight', async () => 'jwt')).rejects.toThrow('save the lowlight video');
    expect(Share.share).not.toHaveBeenCalled();
  });
  it('does not treat an authentication error as an unavailable feature', async () => {
    (fetch as jest.Mock)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ shareToken: 'public-token' }) })
      .mockResolvedValueOnce({ ok: false, status: 401 });
    await expect(sharePublicReel(7, 'lowlight', async () => 'jwt')).rejects.toThrow('Please try again');
    expect(Share.share).not.toHaveBeenCalled();
  });
  it('rejects an incomplete lowlight public response', async () => {
    (fetch as jest.Mock)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ shareToken: 'public-token' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({}) });
    await expect(sharePublicReel(7, 'lowlight', async () => 'jwt')).rejects.toThrow('not ready');
    expect(Share.share).not.toHaveBeenCalled();
  });
});
