import React from 'react';
import { act, create } from 'react-test-renderer';

let mockTop = 48;
jest.mock('react-native', () => {
  const mockReact = require('react');
  return {
    View: ({ children, ...props }: any) => mockReact.createElement('View', props, children ?? null),
    StyleSheet: { absoluteFillObject: {} },
    useWindowDimensions: () => ({ width: 390, height: 800 }),
  };
});
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: mockTop, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
jest.mock('react-native-svg', () => ({ __esModule: true, default: () => null, Circle: () => null, Path: () => null }));

import { StatusBarCover } from '../lib/ScreenBackground';

const render = () => {
  let tree: any;
  act(() => { tree = create(<StatusBarCover background="#0C0A09" />); });
  return tree.root.findAll((node: any) => node.type === 'View' && node.props.testID === 'status-bar-cover');
};

describe('StatusBarCover', () => {
  it('hides scrolled content behind the clock without taking touches', () => {
    mockTop = 48;
    const [cover] = render();
    expect(cover.props.style).toMatchObject({ position: 'absolute', top: 0, height: 48, backgroundColor: '#0C0A09' });
    expect(cover.props.pointerEvents).toBe('none');
  });

  it('draws nothing where there is no status bar', () => {
    mockTop = 0;
    expect(render()).toHaveLength(0);
  });
});
