import AVFoundation
import ExpoModulesCore
import UIKit

/// Private native-module boundary shared with the react-native-webrtc patch.
/// HoopsCamera deliberately does not import or link WebRTC; the WebRTC module
/// observes this notification and owns conversion into RTCVideoFrame.
let hoopsCameraVideoSampleBufferNotification = Notification.Name("HoopsCamera.videoSampleBuffer")
let hoopsCameraOrientationChangedNotification = Notification.Name("HoopsCamera.orientationChanged")

enum HoopsCameraSessionError: Error {
  case cameraPermissionDenied
  case microphonePermissionDenied
  case sessionUnavailable
  case alreadyRecording
  case notRecording
  case cannotChangeFacingWhileRecording
  case recordingFailed(String)
}

extension HoopsCameraSessionError: CustomNSError {
  var errorCode: Int {
    switch self {
    case .cameraPermissionDenied: return 1001
    case .microphonePermissionDenied: return 1002
    case .sessionUnavailable: return 1003
    case .alreadyRecording: return 1004
    case .notRecording: return 1005
    case .cannotChangeFacingWhileRecording: return 1006
    case .recordingFailed: return 1007
    }
  }

  var errorDomain: String {
    "HoopsCamera"
  }

  var errorUserInfo: [String: Any] {
    [NSLocalizedDescriptionKey: localizedDescription]
  }

  var localizedDescription: String {
    switch self {
    case .cameraPermissionDenied:
      return "Camera permission has not been granted."
    case .microphonePermissionDenied:
      return "Microphone permission has not been granted."
    case .sessionUnavailable:
      return "The camera session could not be configured."
    case .alreadyRecording:
      return "A recording is already in progress."
    case .notRecording:
      return "There is no recording in progress."
    case .cannotChangeFacingWhileRecording:
      return "Camera facing cannot change while recording; recording has priority."
    case let .recordingFailed(message):
      return "The camera recording failed: \(message)"
    }
  }
}

/// Owns the only AVCaptureSession used by HoopsCamera. All AVFoundation
/// mutations run on sessionQueue; UI preview layers only observe this session.
final class HoopsCameraSessionController: NSObject, AVCaptureFileOutputRecordingDelegate {
  static let shared = HoopsCameraSessionController()

  let session = AVCaptureSession()
  private let sessionQueue = DispatchQueue(label: "com.hoopsstats.camera.session", qos: .userInitiated)
  private let frameRouter = HoopsCameraFrameRouter()
  private let movieOutput = AVCaptureMovieFileOutput()
  private var videoInput: AVCaptureDeviceInput?
  private var audioInput: AVCaptureDeviceInput?
  private var videoDataOutput: AVCaptureVideoDataOutput?
  private var isConfigured = false
  private var isPreviewAttached = false
  private var isPreviewActive = true
  private var isRecording = false
  private var recordingPromise: Promise?
  // Set once before the first clip; retained across interruption recovery and
  // lens-switch segments. Only Save/Exit releases this game-level orientation.
  private var fixedRecordingOrientation: AVCaptureVideoOrientation?
  private let orientationLock = NSLock()

  var previewOrientation: AVCaptureVideoOrientation? {
    orientationLock.lock()
    defer { orientationLock.unlock() }
    return fixedRecordingOrientation
  }

  func setRecordingOrientation(_ value: String?, promise: Promise) {
    let orientation: AVCaptureVideoOrientation?
    switch value {
    case "portrait": orientation = .portrait
    case "portraitUpsideDown": orientation = .portraitUpsideDown
    case "landscapeLeft": orientation = .landscapeLeft
    case "landscapeRight": orientation = .landscapeRight
    case nil: orientation = nil
    default:
      promise.reject("ERR_HOOPS_CAMERA_ORIENTATION", "Unsupported recording orientation.")
      return
    }
    sessionQueue.async {
      guard !self.isRecording else {
        promise.reject("ERR_HOOPS_CAMERA_ORIENTATION", "Finish recording before changing orientation.")
        return
      }
      self.orientationLock.lock()
      self.fixedRecordingOrientation = orientation
      self.orientationLock.unlock()
      self.applyRecordingOrientation()
      DispatchQueue.main.async {
        NotificationCenter.default.post(name: hoopsCameraOrientationChangedNotification, object: nil)
        promise.resolve()
      }
    }
  }

  private func applyRecordingOrientation() {
    guard let orientation = previewOrientation else { return }
    // The separate Live frame router already owns its rotation policy. Do not
    // rotate its pixel buffers a second time while orienting the local movie.
    if let connection = movieOutput.connection(with: .video), connection.isVideoOrientationSupported {
      connection.videoOrientation = orientation
    }
  }
  private var facing: AVCaptureDevice.Position = .back
  private var normalizedZoom: CGFloat = 0
  private var microphoneMuted = false
  private var lifecycleGeneration = 0
  private var appDidBecomeActiveObserver: NSObjectProtocol?
  private var sessionWasInterruptedObserver: NSObjectProtocol?
  private var sessionInterruptionEndedObserver: NSObjectProtocol?
  private var sessionRuntimeErrorObserver: NSObjectProtocol?
  private var lifecycleInterruptionID: String?
  private var lifecycleInterruptedAtMs: Double?
  private var lifecycleFinalizationComplete = false
  private var lifecycleFinalizedURI: String?
  private var recordingStopReason: String?
  private var recordingFinalizationInFlight = false
  private var sessionInterruptionActive = false
  private var recoveryRestartPending = false
  private let recoveryIntentLock = NSLock()
  private var automaticRecoverySuppressed = false
  private var sharingResumePromise: Promise?

  var eventHandler: ((String, [String: Any]) -> Void)?
  var previewReadyHandler: (() -> Void)?

  private override init() {
    super.init()
    installFrameSink()
    installSessionObservers()
  }

  private func installSessionObservers() {
    sessionWasInterruptedObserver = NotificationCenter.default.addObserver(
      forName: AVCaptureSession.wasInterruptedNotification,
      object: session,
      queue: nil
    ) { [weak self] notification in
      self?.sessionQueue.async {
        guard let self else { return }
        self.sessionInterruptionActive = true
        self.recoveryRestartPending = true
        if self.isRecording && self.recordingStopReason == nil {
          self.recordingStopReason = "session-interruption"
          // An interrupted AVCaptureMovieFileOutput can remain logically
          // recording while no more samples reach the file. Finalize the
          // playable prefix immediately so recovery can start a fresh segment
          // when the session becomes available again.
          if self.movieOutput.isRecording {
            self.recordingFinalizationInFlight = true
            self.movieOutput.stopRecording()
          }
        }
        let reasonValue = notification.userInfo?[AVCaptureSessionInterruptionReasonKey] as? NSNumber
        self.emitState(
          "paused",
          reason: "session-interruption-\(reasonValue?.intValue ?? -1)",
          timestampMs: self.epochMilliseconds()
        )
      }
    }
    sessionInterruptionEndedObserver = NotificationCenter.default.addObserver(
      forName: AVCaptureSession.interruptionEndedNotification,
      object: session,
      queue: nil
    ) { [weak self] _ in
      self?.sessionQueue.async {
        guard let self else { return }
        self.sessionInterruptionActive = false
        self.recoveryRestartPending = true
        self.attemptPendingCaptureRecovery(reason: "session-interruption-ended")
      }
    }
    sessionRuntimeErrorObserver = NotificationCenter.default.addObserver(
      forName: AVCaptureSession.runtimeErrorNotification,
      object: session,
      queue: nil
    ) { [weak self] notification in
      self?.sessionQueue.async {
        guard let self else { return }
        self.recoveryRestartPending = true
        if self.isRecording && self.recordingStopReason == nil {
          self.recordingStopReason = "runtime-error"
          if self.movieOutput.isRecording {
            self.recordingFinalizationInFlight = true
            self.movieOutput.stopRecording()
          }
        }
        let error = notification.userInfo?[AVCaptureSessionErrorKey] as? NSError
        self.emitError(
          .recordingFailed(error?.localizedDescription ?? "The camera session stopped unexpectedly."),
          recoverable: true
        )
        self.sessionQueue.asyncAfter(deadline: .now() + 0.35) {
          self.attemptPendingCaptureRecovery(reason: "runtime-recovered")
        }
      }
    }
  }

  private func attemptPendingCaptureRecovery(reason: String) {
    guard recoveryRestartPending,
          !isAutomaticRecoverySuppressed(),
          !recordingFinalizationInFlight,
          !sessionInterruptionActive,
          !isRecording,
          !movieOutput.isRecording,
          isPreviewAttached,
          isPreviewActive,
          UIApplication.shared.applicationState == .active else {
      return
    }
    recoveryRestartPending = false
    configureIfNeeded()
    // A session can still report isRunning after media services stopped
    // delivering samples. Restart it only after the movie delegate finalized
    // the playable prefix, so startRunning cannot block that callback.
    if session.isRunning {
      session.stopRunning()
    }
    startSessionIfPossible()
    if session.isRunning {
      emitState("previewing", reason: reason, timestampMs: epochMilliseconds())
    }
  }

  private func setAutomaticRecoverySuppressed(_ suppressed: Bool) {
    recoveryIntentLock.lock()
    automaticRecoverySuppressed = suppressed
    recoveryIntentLock.unlock()
  }

  private func isAutomaticRecoverySuppressed() -> Bool {
    recoveryIntentLock.lock()
    let suppressed = automaticRecoverySuppressed
    recoveryIntentLock.unlock()
    return suppressed
  }

  private func installFrameSink() {
    frameRouter.setFrameSink { sampleBuffer in
      NotificationCenter.default.post(
        name: hoopsCameraVideoSampleBufferNotification,
        object: sampleBuffer
      )
    }
    frameRouter.setMjpegFrameSink { [weak self] base64 in
      self?.emitEvent("onMjpegFrame", ["base64": base64])
    }
  }

  func activateFrameRouting() {
    installFrameSink()
  }

  func startMjpeg(promise: Promise) {
    guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else {
      promise.reject(HoopsCameraSessionError.cameraPermissionDenied)
      return
    }
    // Live is only a passive consumer of the existing video-data output. Do
    // not enqueue MJPEG startup on sessionQueue and never call startRunning()
    // from this path: a blocked AVFoundation resume previously left several
    // timed-out Live calls queued ahead of startRecording(), delaying the real
    // movie until the end of the game.
    frameRouter.startMjpeg()
    promise.resolve(nil)
  }

  func stopMjpeg(promise: Promise) {
    // HoopsCameraMjpegFrameProducer is internally synchronized, so cleanup
    // must not wait behind camera-session recovery or recording work either.
    frameRouter.stopMjpeg()
    promise.resolve(nil)
  }

  func permissionStatus() -> [String: String] {
    func status(_ value: AVAuthorizationStatus) -> String {
      switch value {
      case .authorized: return "granted"
      case .denied, .restricted: return "denied"
      case .notDetermined: return "undetermined"
      @unknown default: return "denied"
      }
    }
    return [
      "camera": status(AVCaptureDevice.authorizationStatus(for: .video)),
      "microphone": status(AVCaptureDevice.authorizationStatus(for: .audio))
    ]
  }

  func requestPermissions(promise: Promise) {
    AVCaptureDevice.requestAccess(for: .video) { [weak self] cameraGranted in
      guard let self else {
        promise.reject("ERR_HOOPS_CAMERA_UNAVAILABLE", "The camera module was released.")
        return
      }
      guard cameraGranted else {
        promise.resolve(self.permissionStatus())
        self.emitError(HoopsCameraSessionError.cameraPermissionDenied, recoverable: false)
        return
      }
      AVCaptureDevice.requestAccess(for: .audio) { [weak self] _ in
        guard let self else {
          promise.reject("ERR_HOOPS_CAMERA_UNAVAILABLE", "The camera module was released.")
          return
        }
        self.sessionQueue.async {
          self.configureIfNeeded()
          if self.isPreviewAttached && self.isPreviewActive {
            self.startSessionIfPossible()
          }
          promise.resolve(self.permissionStatus())
        }
      }
    }
  }

  func attachPreview(onReady: (() -> Void)? = nil) {
    sessionQueue.async {
      self.isPreviewAttached = true
      if let onReady {
        self.previewReadyHandler = onReady
      }
      self.configureIfNeeded()
      if self.isPreviewActive {
        self.startSessionIfPossible()
      }
    }
  }

  func detachPreview() {
    sessionQueue.async {
      self.isPreviewAttached = false
      if !self.isRecording {
        self.stopSession()
      }
    }
  }

  func setPreviewActive(_ active: Bool) {
    sessionQueue.async {
      self.isPreviewActive = active
      if active {
        self.configureIfNeeded()
        self.startSessionIfPossible()
      } else if !self.isRecording {
        self.stopSession()
      }
    }
  }

  func suspendForSharing(promise: Promise) {
    sessionQueue.async {
      guard !self.isRecording else {
        promise.reject(
          "ERR_HOOPS_CAMERA_RECORDING_ACTIVE",
          "The camera cannot be suspended for sharing while recording."
        )
        return
      }
      self.isPreviewActive = false
      self.stopSession()
      promise.resolve(nil)
    }
  }

  func resumeAfterSharing(promise: Promise) {
    sessionQueue.async {
      self.isPreviewActive = true
      self.sharingResumePromise = promise
      self.resumeFromLifecycle()
    }
  }

  func setFacing(
    _ value: String,
    promise: Promise? = nil,
    onSuccess: (() -> Void)? = nil,
    onError: ((Exception) -> Void)? = nil
  ) {
    sessionQueue.async {
      guard !self.isRecording else {
        self.reject(
          HoopsCameraSessionError.cannotChangeFacingWhileRecording,
          promise: promise,
          onError: onError
        )
        return
      }
      let position: AVCaptureDevice.Position = value == "front" ? .front : .back
      guard position != self.facing else {
        promise?.resolve(nil)
        onSuccess?()
        return
      }
      guard let device = self.cameraDevice(position: position),
            let input = try? AVCaptureDeviceInput(device: device) else {
        self.reject(
          "ERR_HOOPS_CAMERA_UNAVAILABLE",
          "The requested camera is unavailable.",
          promise: promise,
          onError: onError
        )
        return
      }
      self.session.beginConfiguration()
      if let oldInput = self.videoInput {
        self.session.removeInput(oldInput)
      }
      guard self.session.canAddInput(input) else {
        if let oldInput = self.videoInput {
          self.session.addInput(oldInput)
        }
        self.session.commitConfiguration()
        self.reject(
          "ERR_HOOPS_CAMERA_UNAVAILABLE",
          "The requested camera could not be added.",
          promise: promise,
          onError: onError
        )
        return
      }
      self.session.addInput(input)
      self.session.commitConfiguration()
      self.videoInput = input
      self.facing = position
      self.applyZoom()
      promise?.resolve(nil)
      onSuccess?()
    }
  }

  func setZoom(
    _ value: Double,
    promise: Promise? = nil,
    onSuccess: (() -> Void)? = nil,
    onError: ((Exception) -> Void)? = nil
  ) {
    sessionQueue.async {
      self.normalizedZoom = CGFloat(min(max(value, 0), 1))
      self.applyZoom()
      promise?.resolve(nil)
      onSuccess?()
    }
  }

  func startRecording(muted: Bool, promise: Promise) {
    // A new explicit recording request is the only operation that re-enables
    // interruption recovery after a terminal/manual stop.
    setAutomaticRecoverySuppressed(false)
    sessionQueue.async {
      guard !self.isRecording else {
        promise.reject(HoopsCameraSessionError.alreadyRecording)
        return
      }
      guard self.previewOrientation != nil else {
        promise.reject("ERR_HOOPS_CAMERA_ORIENTATION", "Choose and lock the game orientation before recording.")
        return
      }
      guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else {
        promise.reject(HoopsCameraSessionError.cameraPermissionDenied)
        self.emitError(HoopsCameraSessionError.cameraPermissionDenied, recoverable: false)
        return
      }
      guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
        promise.reject(HoopsCameraSessionError.microphonePermissionDenied)
        self.emitError(HoopsCameraSessionError.microphonePermissionDenied, recoverable: false)
        return
      }

      self.configureIfNeeded()
      guard self.isConfigured,
            self.session.canAddOutput(self.movieOutput) || self.session.outputs.contains(where: { $0 === self.movieOutput }) else {
        promise.reject(HoopsCameraSessionError.sessionUnavailable)
        return
      }
      if !self.session.isRunning {
        self.startSessionIfPossible()
      }
      guard self.session.isRunning else {
        promise.reject(HoopsCameraSessionError.sessionUnavailable)
        self.emitError(HoopsCameraSessionError.sessionUnavailable, recoverable: true)
        return
      }
      self.microphoneMuted = muted
      self.applyMicrophoneMute()
      self.recordingStopReason = nil
      self.lifecycleInterruptionID = nil
      self.lifecycleInterruptedAtMs = nil
      self.lifecycleFinalizationComplete = false
      self.lifecycleFinalizedURI = nil
      self.recordingFinalizationInFlight = false
      let url: URL
      do {
        url = try self.recordingDirectory()
          .appendingPathComponent("hoops-recording-\(Int64(Date().timeIntervalSince1970 * 1000))-\(UUID().uuidString)")
          .appendingPathExtension("mov")
      } catch {
        promise.reject(error)
        self.emitError(HoopsCameraSessionError.recordingFailed("Could not create durable recording storage."), recoverable: true)
        return
      }
      self.recordingPromise = promise
      // Reapply to every finalized/restarted segment, never sample the device
      // again in the middle of a game.
      self.applyRecordingOrientation()
      self.isRecording = true
      self.frameRouter.setRecording(true)
      self.movieOutput.startRecording(to: url, recordingDelegate: self)
    }
  }

  func stopRecording(promise: Promise) {
    // Set suppression before entering sessionQueue. didFinishRecording may
    // already be running there, so cancellation cannot wait behind it.
    setAutomaticRecoverySuppressed(true)
    sessionQueue.async {
      self.recoveryRestartPending = false
      guard self.isRecording else {
        promise.reject(HoopsCameraSessionError.notRecording)
        return
      }
      // An explicit JS stop (End Game, camera switch, or teardown) owns what
      // happens next. It must cancel any automatic interruption recovery so
      // didFinishRecording cannot restart capture behind terminal save intent.
      // The recording delegate resolves the original start promise and this
      // stop promise together after AVFoundation has finalized the file.
      self.recordingPromise = self.recordingPromise ?? promise
      self.stopPromise = promise
      if self.recordingStopReason == nil {
        self.recordingStopReason = "stopped"
      }
      self.recordingFinalizationInFlight = true
      self.movieOutput.stopRecording()
    }
  }

  func recordingDiagnostics(promise: Promise) {
    sessionQueue.async {
      let recording = self.movieOutput.isRecording
      let duration = CMTimeGetSeconds(self.movieOutput.recordedDuration)
      let fileSize: Int64
      if recording {
        let attributes = try? FileManager.default.attributesOfItem(
          atPath: self.movieOutput.outputFileURL?.path ?? ""
        )
        fileSize = (attributes?[.size] as? NSNumber)?.int64Value ?? 0
      } else {
        fileSize = 0
      }
      let safeDuration = duration.isFinite && duration > 0 ? duration : 0
      let bitrate = safeDuration > 0
        ? Int64((Double(fileSize) * 8 / safeDuration).rounded())
        : 0
      promise.resolve([
        "isRecording": recording,
        "fileSizeBytes": fileSize,
        "durationSeconds": safeDuration,
        "bitrateBitsPerSecond": bitrate
      ])
    }
  }

  // App-owned Application Support survives cache purges. Never back up large
  // game masters to iCloud; the server attachment is their eventual backup.
  func recordingDirectory() throws -> URL {
    var directory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("HoopsRecordings", isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try directory.setResourceValues(values)
    return directory
  }

  private var recordingContext: [String: Any]?

  func setRecordingContext(_ json: String, promise: Promise) {
    sessionQueue.async {
      do {
        guard let data = json.data(using: .utf8),
              let context = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              context["clientId"] is String else {
          throw HoopsCameraSessionError.recordingFailed("Missing game recovery identity.")
        }
        self.recordingContext = context
        promise.resolve(nil)
      } catch {
        promise.reject(error)
      }
    }
  }

  func setMicrophoneMuted(_ value: Bool, promise: Promise? = nil) {
    sessionQueue.async {
      self.microphoneMuted = value
      self.applyMicrophoneMute()
      promise?.resolve(nil)
    }
  }

  func stopForLifecycle() {
    sessionQueue.async {
      self.lifecycleGeneration += 1
      guard self.isRecording || self.session.isRunning else {
        return
      }
      if self.isRecording {
        if self.lifecycleInterruptionID == nil {
          self.lifecycleInterruptionID = UUID().uuidString
          self.lifecycleInterruptedAtMs = self.epochMilliseconds()
          self.lifecycleFinalizationComplete = false
          self.lifecycleFinalizedURI = nil
          self.recordingStopReason = "lifecycle"
          self.recordingFinalizationInFlight = true
          self.emitState(
            "paused",
            reason: "lifecycle-interruption",
            interruptionID: self.lifecycleInterruptionID,
            timestampMs: self.lifecycleInterruptedAtMs
          )
        }
        self.movieOutput.stopRecording()
      } else {
        self.stopSession()
        self.emitState("paused", reason: "lifecycle-interruption", interruptionID: nil)
      }
    }
  }

  func resumeFromLifecycle() {
    // Expo's foreground hook can run while UIApplication is still inactive.
    // Starting AVCaptureSession at that point can leave a frozen preview,
    // especially when the iPad rotated while Messages was open. Wait for the
    // authoritative didBecomeActive notification, then allow orientation to
    // settle before restarting capture.
    DispatchQueue.main.async {
      self.removeAppDidBecomeActiveObserver()
      if UIApplication.shared.applicationState == .active {
        self.scheduleLifecycleResume()
        return
      }
      self.appDidBecomeActiveObserver = NotificationCenter.default.addObserver(
        forName: UIApplication.didBecomeActiveNotification,
        object: nil,
        queue: .main
      ) { [weak self] _ in
        guard let self else { return }
        self.removeAppDidBecomeActiveObserver()
        self.scheduleLifecycleResume()
      }
    }
  }

  private func scheduleLifecycleResume() {
    sessionQueue.async {
      self.lifecycleGeneration += 1
      let generation = self.lifecycleGeneration
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
        guard UIApplication.shared.applicationState == .active else {
          return
        }
        self.sessionQueue.async {
          self.completeLifecycleResume(generation: generation)
        }
      }
    }
  }

  private func completeLifecycleResume(generation: Int) {
    guard generation == lifecycleGeneration,
          isPreviewAttached,
          isPreviewActive else {
      return
    }
    // Foreground can beat AVCaptureFileOutput's finalization callback. Keep
    // waiting natively so JS receives one complete checkpoint even if all
    // events emitted while it was suspended were dropped.
    if lifecycleInterruptionID != nil && !lifecycleFinalizationComplete {
      sessionQueue.asyncAfter(deadline: .now() + 0.1) {
        self.completeLifecycleResume(generation: generation)
      }
      return
    }
    configureIfNeeded()
    startSessionIfPossible()
    if session.isRunning {
      var resumePayload: [String: Any] = [:]
      if let interruptionID = lifecycleInterruptionID {
        resumePayload["interruptionId"] = interruptionID
      }
      if let interruptedAtMs = lifecycleInterruptedAtMs {
        resumePayload["interruptedAtMs"] = interruptedAtMs
      }
      if let finalizedURI = lifecycleFinalizedURI {
        resumePayload["finalizedUri"] = finalizedURI
      }
      resumePayload["finalizationComplete"] = lifecycleFinalizationComplete
      resumePayload["timestampMs"] = epochMilliseconds()
      emitEvent("onLifecycleResume", resumePayload)
      sharingResumePromise?.resolve(nil)
      sharingResumePromise = nil
    }
  }

  private func removeAppDidBecomeActiveObserver() {
    if let observer = appDidBecomeActiveObserver {
      NotificationCenter.default.removeObserver(observer)
      appDidBecomeActiveObserver = nil
    }
  }

  func invalidate() {
    // Stop publishing immediately, before the asynchronous session teardown.
    // Any already-queued retained frame observes nil and is safely released.
    frameRouter.setFrameSink(nil)
    frameRouter.stopMjpeg()
    frameRouter.clearMjpegSink()
    DispatchQueue.main.async {
      self.removeAppDidBecomeActiveObserver()
    }
    sessionQueue.async {
      self.lifecycleGeneration += 1
      if self.isRecording {
        self.movieOutput.stopRecording()
      }
      self.stopSession()
      self.recordingPromise = nil
      self.stopPromise = nil
      self.recordingStopReason = nil
      self.recordingFinalizationInFlight = false
      self.sessionInterruptionActive = false
      self.recoveryRestartPending = false
      self.sharingResumePromise?.reject(
        "ERR_HOOPS_CAMERA_DESTROYED",
        "The camera was destroyed while recovering from sharing."
      )
      self.sharingResumePromise = nil
      self.lifecycleInterruptionID = nil
    }
    for observer in [
      sessionWasInterruptedObserver,
      sessionInterruptionEndedObserver,
      sessionRuntimeErrorObserver
    ].compactMap({ $0 }) {
      NotificationCenter.default.removeObserver(observer)
    }
    sessionWasInterruptedObserver = nil
    sessionInterruptionEndedObserver = nil
    sessionRuntimeErrorObserver = nil
  }

  private var stopPromise: Promise?

  private func configureIfNeeded() {
    guard !isConfigured else {
      return
    }
    guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else {
      emitError(HoopsCameraSessionError.cameraPermissionDenied, recoverable: false)
      return
    }
    guard let device = cameraDevice(position: facing),
          let input = try? AVCaptureDeviceInput(device: device),
          session.canAddInput(input) else {
      emitError(HoopsCameraSessionError.sessionUnavailable, recoverable: false)
      return
    }

    session.beginConfiguration()
    session.sessionPreset = .high
    session.addInput(input)
    videoInput = input

    if AVCaptureDevice.authorizationStatus(for: .audio) == .authorized,
       let audioDevice = AVCaptureDevice.default(for: .audio),
       let input = try? AVCaptureDeviceInput(device: audioDevice),
       session.canAddInput(input) {
      session.addInput(input)
      audioInput = input
    }

    if session.canAddOutput(movieOutput) {
      session.addOutput(movieOutput)
    }

    let dataOutput = AVCaptureVideoDataOutput()
    dataOutput.alwaysDiscardsLateVideoFrames = true
    dataOutput.videoSettings = [
      // NV12 is the native camera/WebRTC encoding format. BGRA made the shared
      // Live path move and convert roughly 2.7x more pixel data while the movie
      // recorder was active, which could leave the viewer track starved.
      kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
    ]
    if session.canAddOutput(dataOutput) {
      session.addOutput(dataOutput)
      dataOutput.setSampleBufferDelegate(frameRouter, queue: DispatchQueue(label: "com.hoopsstats.camera.samples", qos: .userInitiated))
      videoDataOutput = dataOutput
    }
    session.commitConfiguration()
    guard session.outputs.contains(where: { $0 === movieOutput }),
          videoDataOutput != nil else {
      emitError(HoopsCameraSessionError.sessionUnavailable, recoverable: false)
      return
    }
    isConfigured = true
    applyZoom()
  }

  private func cameraDevice(position: AVCaptureDevice.Position) -> AVCaptureDevice? {
    AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: position)
      ?? AVCaptureDevice.default(for: .video)
  }

  private func applyZoom() {
    guard let device = videoInput?.device else {
      return
    }
    do {
      try device.lockForConfiguration()
      // Match the 1×–5× scale shown by the recording UI. Keeping this cap in
      // sync makes each normalized button/pinch step predictable on iOS.
      let maxZoom = min(device.activeFormat.videoMaxZoomFactor, 5)
      device.videoZoomFactor = 1 + (maxZoom - 1) * normalizedZoom
      device.unlockForConfiguration()
    } catch {
      emitError(.recordingFailed("Unable to apply camera zoom: \(error.localizedDescription)"), recoverable: true)
    }
  }

  private func applyMicrophoneMute() {
    // Muting the movie output connection preserves the shared capture session
    // and its WebRTC video frames. It also works when toggled during an active
    // recording without stopping/finalizing the current segment.
    if let audioConnection = movieOutput.connection(with: .audio) {
      audioConnection.isEnabled = !microphoneMuted
    }
  }

  private func startSessionIfPossible() {
    guard isConfigured, !session.isRunning else {
      return
    }
    session.startRunning()
    guard session.isRunning else {
      emitError(HoopsCameraSessionError.sessionUnavailable, recoverable: true)
      return
    }
    emitState("previewing", reason: nil)
    previewReadyHandler?()
  }

  private func stopSession() {
    guard session.isRunning else {
      return
    }
    session.stopRunning()
    emitState("stopped", reason: "preview-detached")
  }

  func fileOutput(
    _ output: AVCaptureFileOutput,
    didStartRecordingTo fileURL: URL,
    from connections: [AVCaptureConnection]
  ) {
    sessionQueue.async {
      guard self.isRecording, self.movieOutput.isRecording else {
        return
      }
      self.emitState("recording", reason: nil, timestampMs: self.epochMilliseconds())
    }
  }

  func fileOutput(
    _ output: AVCaptureFileOutput,
    didFinishRecordingTo outputFileURL: URL,
    from connections: [AVCaptureConnection],
    error: Error?
  ) {
    sessionQueue.async {
      let stopReason = self.recordingStopReason
      let resolvedStopReason = stopReason ?? "unexpected"
      self.isRecording = false
      self.frameRouter.setRecording(false)
      let result = ["uri": outputFileURL.absoluteString]
      let startPromise = self.recordingPromise
      let stopPromise = self.stopPromise
      self.recordingPromise = nil
      self.stopPromise = nil

      let successfullyFinished =
        (error as NSError?)?.userInfo[AVErrorRecordingSuccessfullyFinishedKey] as? Bool == true
      let fileAttributes = try? FileManager.default.attributesOfItem(atPath: outputFileURL.path)
      let fileSize = (fileAttributes?[.size] as? NSNumber)?.int64Value ?? 0
      let asset = AVURLAsset(url: outputFileURL)
      let durationSeconds = CMTimeGetSeconds(asset.duration)
      let hasVideoTrack = !asset.tracks(withMediaType: .video).isEmpty
      // AVFoundation can report an interruption error after writing a valid,
      // playable checkpoint. Keep only partial movies that AVFoundation can
      // reopen with a real video timeline; file size alone does not prove a MOV
      // has finalized metadata.
      let hasUsableCheckpoint =
        fileSize > 16_384 &&
        hasVideoTrack &&
        durationSeconds.isFinite &&
        durationSeconds > 0.1
      // Persist before resolving JS promises or emitting an event. This also
      // runs for interruption-finalized clips while JS is suspended.
      if hasUsableCheckpoint {
        do {
          guard var context = self.recordingContext else {
            throw HoopsCameraSessionError.recordingFailed("Recording has no durable game context.")
          }
          context["uris"] = [outputFileURL.absoluteString]
          context["savedAt"] = ISO8601DateFormatter().string(from: Date())
          context["capturing"] = false
          let data = try JSONSerialization.data(withJSONObject: context)
          try data.write(to: URL(fileURLWithPath: outputFileURL.path + ".recovery.json"), options: .atomic)
        } catch {
          self.emitError(HoopsCameraSessionError.recordingFailed("Footage is retained, but its recovery record could not be written: \(error.localizedDescription)"), recoverable: true)
        }
      }
      let shouldRecoverRecording =
        resolvedStopReason == "unexpected" ||
        resolvedStopReason == "session-interruption" ||
        resolvedStopReason == "runtime-error" ||
        resolvedStopReason == "lifecycle"
      if stopReason == "lifecycle" {
        self.lifecycleFinalizationComplete = true
        if hasUsableCheckpoint {
          self.lifecycleFinalizedURI = outputFileURL.absoluteString
        }
      }
      if !hasUsableCheckpoint && !shouldRecoverRecording {
        let cameraError = HoopsCameraSessionError.recordingFailed(
          error?.localizedDescription ?? "The recording did not produce a playable video checkpoint."
        )
        startPromise?.reject(cameraError)
        stopPromise?.reject(cameraError)
        self.emitError(cameraError, recoverable: true)
      } else {
        let finalizedResult = hasUsableCheckpoint ? result : ["uri": ""]
        startPromise?.resolve(finalizedResult)
        stopPromise?.resolve(finalizedResult)
        var finishedPayload: [String: Any] = [
          "uri": hasUsableCheckpoint ? outputFileURL.absoluteString : "",
          "usable": hasUsableCheckpoint,
          "reason": resolvedStopReason,
          "durationSeconds": durationSeconds.isFinite ? durationSeconds : 0,
          "fileSizeBytes": fileSize,
          "error": error?.localizedDescription ?? "",
          "timestampMs": self.epochMilliseconds()
        ]
        if let interruptionID = self.lifecycleInterruptionID {
          finishedPayload["interruptionId"] = interruptionID
        }
        self.emitEvent("onRecordingFinished", finishedPayload)
      }
      self.recordingStopReason = nil
      self.recordingFinalizationInFlight = false
      if stopReason == "lifecycle" {
        // Backgrounding must leave AVFoundation paused after the interrupted
        // file finishes. A later didBecomeActive recovery owns the restart.
        self.stopSession()
        self.emitState(
          "paused",
          reason: "recording-finished",
          interruptionID: self.lifecycleInterruptionID
        )
      } else if self.recoveryRestartPending {
        self.emitState(
          "paused",
          reason: "recording-finished-waiting-recovery",
          interruptionID: self.lifecycleInterruptionID
        )
      } else {
        self.emitState(
          self.session.isRunning && self.isPreviewActive ? "previewing" : "paused",
          reason: self.session.isRunning ? "recording-finished" : "recording-finished-waiting-recovery",
          interruptionID: self.lifecycleInterruptionID
        )
      }
      if !self.isPreviewAttached && !self.isRecording {
        self.stopSession()
      }
      if stopReason != "lifecycle" {
        // Yield one sessionQueue turn so an explicit stop already waiting in
        // the queue can publish terminal recovery suppression first.
        self.sessionQueue.async {
          self.attemptPendingCaptureRecovery(reason: "recording-finalized-recovery")
        }
      }
    }
  }

  private func emitState(
    _ state: String,
    reason: String?,
    interruptionID: String? = nil,
    timestampMs: Double? = nil
  ) {
    var payload: [String: Any] = [
      "state": state,
      "isRecording": isRecording
    ]
    if let reason {
      payload["reason"] = reason
    }
    if let interruptionID {
      payload["interruptionId"] = interruptionID
    }
    if let timestampMs {
      payload["timestampMs"] = timestampMs
    }
    emitEvent("onStateChange", payload)
  }

  private func epochMilliseconds() -> Double {
    Date().timeIntervalSince1970 * 1000
  }

  private func emitError(_ error: HoopsCameraSessionError, recoverable: Bool) {
    emitEvent("onError", [
      "code": "ERR_HOOPS_CAMERA_\(error.errorCode)",
      "message": error.localizedDescription,
      "recoverable": recoverable
    ])
  }

  private func emitEvent(_ name: String, _ payload: [String: Any]) {
    eventHandler?(name, payload)
  }

  private func reject(
    _ error: Error,
    promise: Promise?,
    onError: ((Exception) -> Void)?
  ) {
    if let promise {
      promise.reject(error)
    } else if let exception = error as? Exception {
      onError?(exception)
    } else {
      onError?(Exception(name: "ERR_HOOPS_CAMERA", description: error.localizedDescription, code: "ERR_HOOPS_CAMERA"))
    }
  }

  private func reject(
    _ code: String,
    _ description: String,
    promise: Promise?,
    onError: ((Exception) -> Void)?
  ) {
    if let promise {
      promise.reject(code, description)
    } else {
      onError?(Exception(name: code, description: description, code: code))
    }
  }
}