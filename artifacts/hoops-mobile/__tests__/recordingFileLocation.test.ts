import { currentRecordingUri } from '../lib/recordingFileLocation';

test('rebases a TestFlight recording path to the current container', () => {
  expect(currentRecordingUri(
    'file:///var/mobile/Containers/Data/Application/OLD/Library/Application%20Support/HoopsRecordings/game.mov',
    'file:///var/mobile/Containers/Data/Application/NEW/Library/Application%20Support/HoopsRecordings/',
  )).toBe('file:///var/mobile/Containers/Data/Application/NEW/Library/Application%20Support/HoopsRecordings/game.mov');
});
test('rebases app-owned Android durable recordings', () => {
  expect(currentRecordingUri('file:///old/Documents/recordings/game.mp4', 'file:///new/recordings/'))
    .toBe('file:///new/recordings/game.mp4');
});
test.each(['https://example.test/game.mov', 'file:///photos/game.mov', 'file:///Caches/game.mov'])(
  'does not redirect arbitrary media: %s', uri => expect(currentRecordingUri(uri, 'file:///safe/')).toBeNull(),
);
