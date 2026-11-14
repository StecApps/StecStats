import fs from 'fs';
import path from 'path';
import ts from 'typescript';
import { computeCourtsideLayout } from '@/lib/courtsideLayout';

const screen = fs.readFileSync(path.join(__dirname, '../app/scorekeeper.tsx'), 'utf8');
const native = fs.readFileSync(path.join(__dirname, '../modules/hoops-camera/ios/HoopsCameraSession.swift'), 'utf8');
const preview = fs.readFileSync(path.join(__dirname, '../modules/hoops-camera/ios/HoopsCameraPreviewView.swift'), 'utf8');

// Evaluate the real style factory, not a second set of test-only target sizes.
const factory = ts.transpileModule(screen.slice(screen.indexOf('function makeStyles(')), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText;
const makeStyles = new Function('StyleSheet', 'tekoStyle', `${factory}; return makeStyles;`)(
  { create: (styles: unknown) => styles },
  (size: number) => ({ fontSize: size, lineHeight: Math.ceil(size * 1.3) }),
);

test.each([
  [320, 568], [568, 320], [375, 667], [667, 375],
  [390, 844], [844, 390], [1024, 768], [1180, 820],
])('actual interactive styles meet minimums at %s×%s, including large text', (width, height) => {
  for (const fontScale of [1, 2]) {
    for (const previewVisible of [true, false]) {
      const layout = computeCourtsideLayout({ width, height, fontScale, previewVisible });
      const styles = makeStyles({}, { top: 20, bottom: 20, left: 0, right: 0 }, layout);
      for (const name of ['closeBtn', 'timerBtn', 'halfBtn', 'oppBtn', 'oppQuickBtn',
        'camToolBtn', 'playerChip', 'undoBtn', 'countBtn', 'permBtn',
        'sheetCloseBtn', 'shareLinkBtn', 'stopLiveBtn', 'cancelUploadBtn', 'saveBtn']) {
        const style = styles[name];
        expect(style).toBeDefined();
        expect(style.minHeight ?? style.height).toBeGreaterThanOrEqual(44);
        expect(style.minWidth ?? style.width).toBeGreaterThanOrEqual(44);
      }
      expect(styles.makeBtn.minHeight).toBeGreaterThanOrEqual(60);
      expect(styles.missBtn.minHeight).toBeGreaterThanOrEqual(60);
      expect(layout.shootColumnWidth).toBeGreaterThanOrEqual(60);
      expect(layout.countButtonWidth).toBeGreaterThanOrEqual(60);
      expect(styles.countBtn.minHeight).toBeGreaterThanOrEqual(60);
    }
  }
});

test('screen owns wake/unlock lifecycle, both capture starts await the lock, and undo removes tags', () => {
  expect(screen).toContain('void session.wake()');
  expect(screen).toContain('session.close()');
  expect(screen).toContain('await session.release(sessionIsTablet)');
  const localStart = screen.slice(screen.indexOf('async function startRecording()'), screen.indexOf('async function startRecording()') + 4500);
  expect(localStart).toContain('recordingStartPendingRef.current');
  expect(localStart.indexOf('recordingStartPendingRef.current = true')).toBeLessThan(localStart.indexOf('await ensureRecordingOrientation()'));
  expect(localStart.indexOf('await ensureRecordingOrientation()')).toBeLessThan(localStart.indexOf('recordingStartedRef.current = true'));
  const dailyStart = screen.slice(screen.indexOf('async function activateLiveBroadcast'), screen.indexOf('async function activateLiveBroadcast') + 2500);
  expect(dailyStart.indexOf('await ensureRecordingOrientation()')).toBeLessThan(dailyStart.indexOf('await startDailyBroadcast'));
  expect(screen).toContain("setEvents((prev) => undoTaggedPlay(prev, selectedPlayerId, action === 'undoMake' ? statField : String(attKey)))");
  expect(screen).toContain('setEvents((prev) => undoTaggedPlay(prev, selectedPlayerId, String(field)))');
  expect(screen).toMatch(/setSelectedPlayerId\(p.id\);[\s\S]{0,100}Haptics.impactAsync/);
});

test('native recording freezes preview/movie orientation across finalized segments', () => {
  expect(native).toContain('guard self.previewOrientation != nil');
  const start = native.slice(native.indexOf('func startRecording('), native.indexOf('func stopRecording('));
  expect(start.indexOf('self.applyRecordingOrientation()')).toBeLessThan(start.indexOf('self.movieOutput.startRecording'));
  expect(start).not.toContain('UIDevice.current.orientation');
  expect(native).toContain('connection.videoOrientation = orientation');
  expect(preview).toContain('if let fixed = controller.previewOrientation');
  expect(preview).toContain('connection.videoOrientation = fixed');
  expect(preview).toContain('case .landscapeLeft: connection.videoOrientation = .landscapeRight');
});
