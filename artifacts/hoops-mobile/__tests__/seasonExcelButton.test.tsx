import React from 'react';
import { act, create } from 'react-test-renderer';

const mockOpen = jest.fn();
const mockAlert = jest.fn();
const mockAsk = jest.fn();
jest.mock('react-native', () => {
  const mockReact = require('react');
  const plain = (name: string) => ({ children, ...props }: any) => mockReact.createElement(name, props, children ?? null);
  return {
    ActivityIndicator: plain('ActivityIndicator'), Text: plain('Text'), TouchableOpacity: plain('TouchableOpacity'),
    StyleSheet: { create: (styles: any) => styles },
    Alert: { alert: (...args: any[]) => mockAlert(...args) },
    Linking: { openURL: (...args: any[]) => mockOpen(...args) },
  };
});
jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('@/hooks/useColors', () => ({ useColors: () => ({}) }));
jest.mock('@workspace/api-client-react', () => ({ createSeasonExport: (...args: any[]) => mockAsk(...args) }));

import { SeasonExcelButton } from '../components/SeasonExcelButton';

const press = async (props: React.ComponentProps<typeof SeasonExcelButton>) => {
  let tree: any;
  act(() => { tree = create(<SeasonExcelButton {...props} />); });
  await act(async () => { tree.root.find((node: any) => node.type === 'TouchableOpacity').props.onPress(); });
};

describe('season Excel button', () => {
  beforeEach(() => {
    mockOpen.mockReset().mockResolvedValue(true);
    mockAlert.mockReset();
    mockAsk.mockReset().mockResolvedValue({ path: '/api/exports/season/abc.def', fileName: 'x.xlsx' });
  });

  it('asks for exactly what is on screen and opens the file', async () => {
    await press({ season: 2026, teamId: 5, playerId: 9 });
    expect(mockAsk).toHaveBeenCalledWith({ seasonYear: 2026, teamId: 5, playerId: 9 });
    expect(mockOpen).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/[^/]+\/api\/exports\/season\/abc\.def$/));
    expect(mockAlert).not.toHaveBeenCalled();
  });

  it('leaves out what is not picked', async () => {
    await press({ season: 'all', playerId: null });
    expect(mockAsk).toHaveBeenCalledWith({});
  });

  it('says so when the file cannot be made', async () => {
    mockAsk.mockRejectedValue(new Error('404'));
    await press({ season: 2026, playerId: null });
    expect(mockOpen).not.toHaveBeenCalled();
    expect(mockAlert).toHaveBeenCalledWith("Couldn't make the Excel file", expect.any(String));
  });
});
