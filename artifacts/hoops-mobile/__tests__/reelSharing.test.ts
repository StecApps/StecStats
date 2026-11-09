import { Share } from 'react-native';
import { getPublicReelUrl, sharePublicReel } from '../lib/reelSharing';
jest.mock('react-native', () => ({ Share: { share: jest.fn().mockResolvedValue({}) } }));
describe('native reel share parity', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ shareToken: 'public-token' }) });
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
});
