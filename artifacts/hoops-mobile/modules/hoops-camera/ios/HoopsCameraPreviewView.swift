import AVFoundation
import ExpoModulesCore
import UIKit

final class HoopsCameraPreviewView: ExpoView {
  private let controller = HoopsCameraSessionController.shared
  private let previewLayer: AVCaptureVideoPreviewLayer
  private var active = true
  private var facing = "back"
  private var normalizedZoom = 0.0
  private var orientationObserver: NSObjectProtocol?
  private var deviceOrientationObserver: NSObjectProtocol?

  let onPreviewReady = EventDispatcher()
  let onPreviewError = EventDispatcher()

  required init(appContext: AppContext? = nil) {
    previewLayer = AVCaptureVideoPreviewLayer(session: HoopsCameraSessionController.shared.session)
    super.init(appContext: appContext)
    backgroundColor = .black
    previewLayer.videoGravity = .resizeAspectFill
    layer.addSublayer(previewLayer)
    UIDevice.current.beginGeneratingDeviceOrientationNotifications()
    orientationObserver = NotificationCenter.default.addObserver(
      forName: hoopsCameraOrientationChangedNotification, object: nil, queue: .main
    ) { [weak self] _ in self?.updatePreviewOrientation() }
    deviceOrientationObserver = NotificationCenter.default.addObserver(
      forName: UIDevice.orientationDidChangeNotification, object: nil, queue: .main
    ) { [weak self] _ in self?.updatePreviewOrientation() }
    controller.attachPreview { [weak self] in
      DispatchQueue.main.async {
        self?.onPreviewReady(["state": "previewing"])
      }
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    previewLayer.frame = bounds
    updatePreviewOrientation()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      controller.detachPreview()
    } else {
      controller.attachPreview()
    }
  }

  deinit {
    if let orientationObserver { NotificationCenter.default.removeObserver(orientationObserver) }
    if let deviceOrientationObserver { NotificationCenter.default.removeObserver(deviceOrientationObserver) }
    UIDevice.current.endGeneratingDeviceOrientationNotifications()
    controller.detachPreview()
  }

  private func updatePreviewOrientation() {
    guard let connection = previewLayer.connection, connection.isVideoOrientationSupported else { return }
    if let fixed = controller.previewOrientation {
      connection.videoOrientation = fixed
      return
    }
    // Before recording, follow physical orientation. Left/right device and
    // capture orientation names are reversed by Apple's APIs.
    switch UIDevice.current.orientation {
    case .portrait: connection.videoOrientation = .portrait
    case .portraitUpsideDown: connection.videoOrientation = .portraitUpsideDown
    case .landscapeLeft: connection.videoOrientation = .landscapeRight
    case .landscapeRight: connection.videoOrientation = .landscapeLeft
    default:
      if let interface = window?.windowScene?.interfaceOrientation {
        switch interface {
        case .landscapeLeft: connection.videoOrientation = .landscapeLeft
        case .landscapeRight: connection.videoOrientation = .landscapeRight
        case .portraitUpsideDown: connection.videoOrientation = .portraitUpsideDown
        default: connection.videoOrientation = .portrait
        }
      }
    }
  }

  func updateActive(_ value: Bool) {
    active = value
    controller.setPreviewActive(value)
  }

  func updateFacing(_ value: String) {
    facing = value
    controller.setFacing(
      value,
      onSuccess: { [weak self] in
        self?.onPreviewReady(["state": "previewing"])
      },
      onError: { [weak self] exception in
        self?.onPreviewError([
          "code": exception.code,
          "message": exception.description,
          "recoverable": true
        ])
      }
    )
  }

  func updateZoom(_ value: Double) {
    normalizedZoom = value
    controller.setZoom(value)
  }
}