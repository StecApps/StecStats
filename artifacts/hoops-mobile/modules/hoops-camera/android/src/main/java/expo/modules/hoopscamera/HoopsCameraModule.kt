/*
 * PARKED ANDROID DRAFT — NOT REGISTERED OR BUILT.
 * expo-module.config.json intentionally excludes Android until this native
 * implementation can be compiled and verified on a real device.
 */
package expo.modules.hoopscamera

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.ImageFormat
import android.graphics.Rect
import android.graphics.SurfaceTexture
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.media.Image
import android.media.ImageReader
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import android.util.Size
import android.view.Surface
import android.view.TextureView
import android.view.ViewGroup
import androidx.core.content.ContextCompat
import expo.modules.interfaces.permissions.Permissions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView
import org.webrtc.JavaI420Buffer
import org.webrtc.VideoFrame
import java.io.File
import java.lang.reflect.Method
import java.nio.ByteBuffer
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.max
import kotlin.math.min

private const val TAG = "HoopsCamera"
private const val VIDEO_WIDTH = 1280
private const val VIDEO_HEIGHT = 720
private const val VIDEO_FPS = 30
private const val VIDEO_BITRATE = 5_000_000

/**
 * Android counterpart to HoopsCameraSession. Camera2 owns one device and
 * sends each YUV frame both to the WebRTC external-frame bridge and to an
 * ImageReader; MediaRecorder is attached as a second Camera2 output for local
 * segments. The native capability remains deliberately off until the runtime
 * fallback contract has been exercised on supported Android devices.
 */
class HoopsCameraModule : Module() {
  private val controller by lazy {
    AndroidHoopsCameraController(appContext.reactContext ?: throw IllegalStateException("React context unavailable"))
  }

  override fun definition() = ModuleDefinition {
    Name("HoopsCamera")
    Events("onStateChange", "onError", "onRecordingFinished", "onLifecycleResume", "onMjpegFrame")

    OnCreate {
      HoopsCameraEventSink.dispatch = { eventName, payload ->
        sendEvent(eventName, payload)
      }
    }

    Constants {
      mapOf(
        "frameQueueCapacity" to 1,
        "recordingHasPriority" to true,
        "supportsWebRTCFrameSink" to AndroidWebRTCFrameBridge.isAvailable(),
        // Keep this false until the Camera2+MediaRecorder fallback behavior is
        // verified on-device. Current store builds do not contain this module.
        "supportsDailyLocalRecording" to false
      )
    }

    View(HoopsCameraPreviewView::class) {
      Events("onPreviewReady", "onPreviewError")
      Prop("active") { view: HoopsCameraPreviewView, active: Boolean ->
        view.setActive(active)
      }
      Prop("facing") { view: HoopsCameraPreviewView, facing: String ->
        view.setFacing(facing)
      }
      Prop("zoom") { view: HoopsCameraPreviewView, zoom: Double ->
        view.setZoom(zoom)
      }
    }

    AsyncFunction("getPermissionStatusAsync") {
      controller.permissionStatus()
    }

    AsyncFunction("requestPermissionsAsync") { promise: Promise ->
      val manager = appContext.permissions
        ?: throw IllegalStateException("Expo permissions manager unavailable")
      Permissions.askForPermissionsWithPermissionsManager(
        manager,
        promise,
        Manifest.permission.CAMERA,
        Manifest.permission.RECORD_AUDIO
      )
    }

    AsyncFunction("getRecordingDirectoryAsync") {
      val dir = File(requireNotNull(appContext.reactContext).filesDir, "recordings")
      if (!dir.exists() && !dir.mkdirs()) throw IllegalStateException("Could not create recording directory")
      dir.toURI().toString().let { if (it.endsWith("/")) it else "$it/" }
    }

    AsyncFunction("setRecordingContextAsync") { json: String ->
      controller.setRecordingContext(json)
    }

    AsyncFunction("startRecordingAsync") { muted: Boolean, promise: Promise ->
      controller.startRecording(muted, promise)
    }

    AsyncFunction("stopRecordingAsync") { promise: Promise ->
      controller.stopRecording(promise)
    }

    AsyncFunction("getRecordingDiagnosticsAsync") {
      controller.diagnostics()
    }

    AsyncFunction("setMicrophoneMutedAsync") { muted: Boolean ->
      controller.setMicrophoneMuted(muted)
    }

    AsyncFunction("setFacingAsync") { facing: String ->
      require(facing == "front" || facing == "back") { "Facing must be front or back." }
      controller.setFacing(facing)
    }

    AsyncFunction("setZoomAsync") { zoom: Double ->
      require(zoom.isFinite() && zoom in 0.0..1.0) { "Zoom must be between 0 and 1." }
      controller.setZoom(zoom)
    }

    AsyncFunction("suspendForSharingAsync") {
      controller.suspendCapture()
    }

    AsyncFunction("resumeAfterSharingAsync") {
      controller.resumeCapture()
    }

    OnAppEntersBackground {
      controller.stopForLifecycle()
    }
    OnAppEntersForeground {
      controller.resumeFromLifecycle()
    }
    OnDestroy {
      controller.release()
      HoopsCameraEventSink.dispatch = null
    }
  }
}

private class HoopsCameraPreviewView(context: Context, appContext: expo.modules.kotlin.AppContext) :
  ExpoView(context, appContext), TextureView.SurfaceTextureListener {
  private val texture = TextureView(context)
  private var active = false
  private var facing = "back"
  private var zoom = 0.0
  var onPreviewReady by expo.modules.kotlin.viewevent.EventDispatcher()
  var onPreviewError by expo.modules.kotlin.viewevent.EventDispatcher()

  init {
    addView(texture, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    texture.surfaceTextureListener = this
  }

  fun setActive(value: Boolean) {
    active = value
    if (active && texture.isAvailable) open()
    if (!active) AndroidHoopsCameraController.shared?.detachPreview()
  }

  fun setFacing(value: String) {
    if (value != "front" && value != "back") return
    facing = value
    if (active && texture.isAvailable) open()
  }

  fun setZoom(value: Double) {
    zoom = value.coerceIn(0.0, 1.0)
    AndroidHoopsCameraController.shared?.setZoom(zoom)
  }

  private fun open() {
    texture.surfaceTexture?.let {
      AndroidHoopsCameraController.shared?.attachPreview(it, texture.width, texture.height, facing, zoom) {
        onPreviewReady(mapOf("state" to "previewing"))
      }
    }
  }

  override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
    if (active) open()
  }

  override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) = Unit
  override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
    AndroidHoopsCameraController.shared?.detachPreview()
    return true
  }
  override fun onSurfaceTextureUpdated(surface: SurfaceTexture) = Unit
}

/**
 * Single Camera2 owner. A YUV_420_888 ImageReader feeds WebRTC; MediaRecorder
 * uses a separate output surface, and the preview uses the same camera device.
 * Device-specific output-combination failures are rejected with a named error
 * so the JS Daily path can fall back instead of leaving a half-open capture.
 */
private class AndroidHoopsCameraController(private val context: Context) {
  companion object {
    @Volatile var shared: AndroidHoopsCameraController? = null
      private set
  }

  private val manager = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
  private val frameCount = AtomicLong(0)
  private val handlerThread = HandlerThread("HoopsCamera-Camera2").apply { start() }
  private val handler = Handler(handlerThread.looper)
  private var camera: CameraDevice? = null
  private var session: CameraCaptureSession? = null
  private var imageReader: ImageReader? = null
  private var previewSurface: Surface? = null
  private var previewTexture: SurfaceTexture? = null
  private var recorder: MediaRecorder? = null
  private var recorderSurface: Surface? = null
  private var recorderFile: File? = null
  private var startPromise: Promise? = null
  private var pendingStartPromise: Promise? = null
  private var stopPromise: Promise? = null
  private var recording = false
  private var recordingStartedAt = 0L
  private var muted = false
  private var facing = "back"
  private var zoom = 0.0
  private var suspended = false
  private var previewSize = Size(VIDEO_WIDTH, VIDEO_HEIGHT)
  private var contextJson = "{}"

  init {
    shared = this
  }

  fun permissionStatus(): Map<String, String> = mapOf(
    "camera" to permission(Manifest.permission.CAMERA),
    "microphone" to permission(Manifest.permission.RECORD_AUDIO)
  )

  private fun permission(name: String): String =
    if (ContextCompat.checkSelfPermission(context, name) == PackageManager.PERMISSION_GRANTED) "granted" else "denied"

  @SuppressLint("MissingPermission")
  fun attachPreview(texture: SurfaceTexture, width: Int, height: Int, requestedFacing: String, requestedZoom: Double, ready: () -> Unit) {
    if (suspended) return
    facing = requestedFacing
    zoom = requestedZoom
    previewTexture = texture
    previewSize = chooseSize(requestedFacing)
    texture.setDefaultBufferSize(previewSize.width, previewSize.height)
    previewSurface = Surface(texture)
    if (camera?.id == findCameraId(requestedFacing)) {
      configureSession(includeRecorder = recording, onReady = ready)
      return
    }
    closeCamera()
    if (permission(Manifest.permission.CAMERA) != "granted") {
      Log.w(TAG, "Camera2 capture not opened: CAMERA permission is not granted.")
      return
    }
    val id = findCameraId(requestedFacing) ?: run {
      Log.w(TAG, "Camera2 capture unavailable: no $requestedFacing camera.")
      return
    }
    manager.openCamera(id, object : CameraDevice.StateCallback() {
      override fun onOpened(device: CameraDevice) {
        camera = device
        configureSession(includeRecorder = recording, onReady = ready)
      }
      override fun onDisconnected(device: CameraDevice) {
        Log.w(TAG, "Camera2 disconnected; local Live copy is unavailable.")
        device.close()
        if (camera === device) camera = null
        failPendingStart("ERR_HOOPS_CAMERA_DISCONNECTED", "Camera2 disconnected before local recording could start.")
      }
      override fun onError(device: CameraDevice, error: Int) {
        Log.e(TAG, "Camera2 failed with code $error; Daily should use its own camera.")
        device.close()
        if (camera === device) camera = null
        failPendingStart("ERR_HOOPS_CAMERA_OPEN", "Camera2 failed to open (code $error).")
      }
    }, handler)
  }

  private fun findCameraId(wanted: String): String? = manager.cameraIdList.firstOrNull { id ->
    val lens = manager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING)
    if (wanted == "front") lens == CameraCharacteristics.LENS_FACING_FRONT else lens == CameraCharacteristics.LENS_FACING_BACK
  }

  private fun chooseSize(wanted: String): Size {
    val id = findCameraId(wanted) ?: return Size(VIDEO_WIDTH, VIDEO_HEIGHT)
    val choices = manager.getCameraCharacteristics(id)
      .get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
      ?.getOutputSizes(ImageFormat.YUV_420_888).orEmpty()
    return choices.firstOrNull { it.width == VIDEO_WIDTH && it.height == VIDEO_HEIGHT }
      ?: choices.filter { it.width <= VIDEO_WIDTH && it.height <= VIDEO_HEIGHT }
        .maxByOrNull { it.width * it.height }
      ?: Size(VIDEO_WIDTH, VIDEO_HEIGHT)
  }

  private fun configureSession(
    includeRecorder: Boolean,
    onReady: () -> Unit = {},
    onFailure: (Throwable) -> Unit = {}
  ) {
    val device = camera ?: run {
      onFailure(IllegalStateException("Camera2 is not open."))
      return
    }
    val preview = previewSurface ?: run {
      onFailure(IllegalStateException("Camera preview is not attached."))
      return
    }
    try {
      if (imageReader == null) {
        imageReader = ImageReader.newInstance(previewSize.width, previewSize.height, ImageFormat.YUV_420_888, 2).apply {
          setOnImageAvailableListener({ reader ->
            val image = reader.acquireLatestImage() ?: return@setOnImageAvailableListener
            try { forwardFrame(image) } catch (error: Throwable) {
              Log.w(TAG, "Could not forward a Camera2 frame to Daily.", error)
            } finally { image.close() }
          }, handler)
        }
      }
      val outputs = mutableListOf(preview, imageReader!!.surface)
      if (includeRecorder) recorderSurface?.let(outputs::add)
      session?.close()
      device.createCaptureSession(outputs, object : CameraCaptureSession.StateCallback() {
        override fun onConfigured(configured: CameraCaptureSession) {
          session = configured
          try {
            val request = device.createCaptureRequest(CameraDevice.TEMPLATE_RECORD).apply {
              addTarget(preview)
              addTarget(imageReader!!.surface)
              if (includeRecorder) recorderSurface?.let(::addTarget)
              set(CaptureRequest.CONTROL_MODE, CaptureRequest.CONTROL_MODE_AUTO)
              set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_VIDEO)
              applyZoom(this)
            }
            configured.setRepeatingRequest(request.build(), null, handler)
            if (!AndroidWebRTCFrameBridge.setCaptureStarted(true)) {
              throw IllegalStateException("The patched WebRTC external-frame bridge is unavailable.")
            }
            onReady()
          } catch (error: Throwable) {
            Log.e(TAG, "Camera2 could not start repeating capture.", error)
            emitError("camera-session-failed", error.message ?: "Camera capture could not start.")
            onFailure(error)
          }
        }
        override fun onConfigureFailed(failed: CameraCaptureSession) {
          val error = IllegalStateException(
            "Camera2 rejected the preview, WebRTC frame, and MediaRecorder output combination."
          )
          Log.e(TAG, "${error.message} Falling back to Daily's own camera.", error)
          emitError("camera-output-combination-unsupported", error.message ?: "Camera output combination is unsupported.")
          onFailure(error)
        }
      }, handler)
    } catch (error: Throwable) {
      Log.e(TAG, "Camera2 session setup failed; falling back to Daily camera.", error)
      emitError("camera-session-failed", error.message ?: "Camera session could not be configured.")
      onFailure(error)
    }
  }

  private fun applyZoom(request: CaptureRequest.Builder) {
    val id = camera?.id ?: return
    val characteristics = manager.getCameraCharacteristics(id)
    val active = characteristics.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE) ?: return
    val maxZoom = characteristics.get(CameraCharacteristics.SCALER_AVAILABLE_MAX_DIGITAL_ZOOM) ?: 1f
    val factor = 1f + zoom.toFloat() * (min(5f, maxZoom) - 1f)
    val cropWidth = (active.width() / factor).toInt()
    val cropHeight = (active.height() / factor).toInt()
    val left = (active.width() - cropWidth) / 2
    val top = (active.height() - cropHeight) / 2
    request.set(CaptureRequest.SCALER_CROP_REGION, Rect(active.left + left, active.top + top, active.left + left + cropWidth, active.top + top + cropHeight))
  }

  private fun forwardFrame(image: Image) {
    if (image.planes.size < 3) return
    val buffer = JavaI420Buffer.allocate(image.width, image.height)
    copyPlane(image.planes[0].buffer, image.planes[0].rowStride, image.planes[0].pixelStride, buffer.dataY, buffer.strideY, image.width, image.height)
    copyPlane(image.planes[1].buffer, image.planes[1].rowStride, image.planes[1].pixelStride, buffer.dataU, buffer.strideU, image.width / 2, image.height / 2)
    copyPlane(image.planes[2].buffer, image.planes[2].rowStride, image.planes[2].pixelStride, buffer.dataV, buffer.strideV, image.width / 2, image.height / 2)
    val frame = VideoFrame(buffer, 0, image.timestamp)
    try {
      if (AndroidWebRTCFrameBridge.submit(frame)) frameCount.incrementAndGet()
    } finally {
      frame.release()
    }
  }

  private fun copyPlane(source: ByteBuffer, rowStride: Int, pixelStride: Int, target: ByteBuffer, targetStride: Int, width: Int, height: Int) {
    val row = ByteArray(width)
    for (y in 0 until height) {
      for (x in 0 until width) row[x] = source.get(y * rowStride + x * pixelStride)
      target.position(y * targetStride)
      target.put(row)
    }
  }

  fun startRecording(isMuted: Boolean, promise: Promise) {
    if (recording) {
      promise.reject("ERR_HOOPS_CAMERA_RECORDING", "Camera is already recording.", null)
      return
    }
    if (permission(Manifest.permission.CAMERA) != "granted" || permission(Manifest.permission.RECORD_AUDIO) != "granted") {
      promise.reject("ERR_HOOPS_CAMERA_PERMISSION", "Camera and microphone permissions are required.", null)
      emitError("permission-denied", "Camera and microphone permissions are required.")
      return
    }
    val dir = File(context.cacheDir, "Camera")
    if (!dir.exists() && !dir.mkdirs()) {
      promise.reject("ERR_HOOPS_CAMERA_STORAGE", "Could not create temporary recording storage.", null)
      return
    }
    val file = File(dir, "hoops-recording-${System.currentTimeMillis()}-${UUID.randomUUID()}.mp4")
    val output = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(context) else @Suppress("DEPRECATION") MediaRecorder()
    try {
      if (!isMuted) output.setAudioSource(MediaRecorder.AudioSource.MIC)
      output.setVideoSource(MediaRecorder.VideoSource.SURFACE)
      output.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
      output.setOutputFile(file.absolutePath)
      output.setVideoEncoder(MediaRecorder.VideoEncoder.H264)
      if (!isMuted) output.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
      output.setVideoSize(previewSize.width, previewSize.height)
      output.setVideoFrameRate(VIDEO_FPS)
      output.setVideoEncodingBitRate(VIDEO_BITRATE)
      if (!isMuted) {
        output.setAudioEncodingBitRate(128_000)
        output.setAudioSamplingRate(44_100)
      }
      output.setOrientationHint(if (previewSize.width >= previewSize.height) 0 else 90)
      output.prepare()
      recorder = output
      recorderSurface = output.surface
      recorderFile = file
      muted = isMuted
      startPromise = promise
      pendingStartPromise = promise
      configureSession(
        includeRecorder = true,
        onReady = {
          try {
            output.start()
            recording = true
            recordingStartedAt = System.currentTimeMillis()
            pendingStartPromise = null
            emitState("recording", true, recordingStartedAt)
          } catch (error: Throwable) {
            Log.e(TAG, "MediaRecorder could not start with the shared Camera2 session.", error)
            failRecordingStart(promise, "ERR_HOOPS_CAMERA_RECORDING", error)
          }
        },
        onFailure = { error ->
          failRecordingStart(promise, "ERR_HOOPS_CAMERA_OUTPUT_COMBINATION", error)
        }
      )
    } catch (error: Throwable) {
      Log.e(TAG, "Device rejected simultaneous Camera2 stream and MediaRecorder outputs; Daily should use its own camera.", error)
      failRecordingStart(promise, "ERR_HOOPS_CAMERA_OUTPUT_COMBINATION", error)
    }
  }

  fun stopRecording(promise: Promise) {
    stopRecordingInternal(promise)
  }

  private fun stopRecordingInternal(promise: Promise?) {
    if (!recording) {
      promise?.reject("ERR_HOOPS_CAMERA_NOT_RECORDING", "Camera is not recording.", null)
      return
    }
    stopPromise = promise
    try {
      recorder?.stop()
      recording = false
      val stoppedAt = System.currentTimeMillis()
      emitState("paused", false, stoppedAt)
      val result = recorderFile?.takeIf { it.exists() && it.length() > 0 }
        ?: throw IllegalStateException("MediaRecorder produced an empty file.")
      val uri = "file://${result.absolutePath}"
      val recordingResult = mapOf("uri" to uri)
      startPromise?.resolve(recordingResult)
      stopPromise?.resolve(recordingResult)
      emitEvent("onRecordingFinished", mapOf(
        "uri" to uri,
        "usable" to true,
        "fileSizeBytes" to result.length(),
        "durationSeconds" to ((stoppedAt - recordingStartedAt) / 1000.0),
        "timestampMs" to stoppedAt
      ))
    } catch (error: Throwable) {
      emitError("recording-finalize-failed", error.message ?: "Local recording could not be finalized.")
      startPromise?.reject("ERR_HOOPS_CAMERA_RECORDING", error.message ?: "Local recording failed.", error)
      stopPromise?.reject("ERR_HOOPS_CAMERA_RECORDING", error.message ?: "Local recording failed.", error)
    } finally {
      startPromise = null
      stopPromise = null
      cleanupRecorder()
      configureSession(includeRecorder = false)
    }
  }

  fun diagnostics(): Map<String, Any> {
    val file = recorderFile
    val size = if (recording) file?.takeIf { it.exists() }?.length() ?: 0L else 0L
    val duration = if (recording) max(1L, System.currentTimeMillis() - recordingStartedAt) / 1000.0 else 0.0
    return mapOf("isRecording" to recording, "fileSizeBytes" to size, "durationSeconds" to duration, "bitrateBitsPerSecond" to if (duration > 0) (size * 8 / duration).toLong() else 0L)
  }

  fun setRecordingContext(json: String) { contextJson = json }
  fun setMicrophoneMuted(value: Boolean) { muted = value }
  fun setFacing(value: String) {
    facing = value
    previewTexture?.let { attachPreview(it, previewSize.width, previewSize.height, facing, zoom) {} }
  }
  fun setZoom(value: Double) {
    zoom = value.coerceIn(0.0, 1.0)
    val device = camera ?: return
    val target = session ?: return
    try {
      val request = device.createCaptureRequest(CameraDevice.TEMPLATE_RECORD).apply {
        previewSurface?.let(::addTarget)
        imageReader?.surface?.let(::addTarget)
        if (recording) recorderSurface?.let(::addTarget)
        applyZoom(this)
      }
      target.setRepeatingRequest(request.build(), null, handler)
    } catch (error: Throwable) { Log.w(TAG, "Could not update digital zoom.", error) }
  }

  fun suspendCapture() { suspended = true; closeCamera() }
  fun resumeCapture() { suspended = false; previewTexture?.let { attachPreview(it, previewSize.width, previewSize.height, facing, zoom) {} } }
  fun stopForLifecycle() {
    if (recording) stopRecordingInternal(null)
    closeCamera()
  }
  fun resumeFromLifecycle() { resumeCapture() }
  fun detachPreview() { if (!recording) closeCamera() }
  fun release() { if (recording) stopRecordingInternal(null); closeCamera(); handlerThread.quitSafely(); if (shared === this) shared = null }

  private fun failPendingStart(code: String, message: String) {
    val promise = pendingStartPromise ?: return
    failRecordingStart(promise, code, IllegalStateException(message))
  }

  private fun failRecordingStart(promise: Promise, code: String, error: Throwable) {
    if (pendingStartPromise !== promise) return
    pendingStartPromise = null
    startPromise = null
    recording = false
    Log.e(TAG, "${error.message ?: "Shared local recording failed."} Daily should continue with its own camera.", error)
    emitError("recording-start-failed", error.message ?: "Local recording could not start.")
    cleanupRecorder(deleteIncompleteFile = true)
    promise.reject(code, error.message ?: "Local recording could not start.", error)
    // Restore the preview/WebRTC-only session when the added recorder surface
    // was rejected. JavaScript can then replace the Daily track with Daily's
    // built-in camera capture without leaving this Camera2 session wedged.
    configureSession(includeRecorder = false)
  }

  private fun cleanupRecorder(deleteIncompleteFile: Boolean = false) {
    val incomplete = recorderFile
    try { recorder?.reset() } catch (_: Throwable) {}
    try { recorder?.release() } catch (_: Throwable) {}
    recorder = null
    recorderSurface?.release()
    recorderSurface = null
    recorderFile = null
    if (deleteIncompleteFile) {
      try { incomplete?.delete() } catch (_: Throwable) {}
    }
  }

  private fun closeCamera() {
    AndroidWebRTCFrameBridge.setCaptureStarted(false)
    try { session?.close() } catch (_: Throwable) {}
    session = null
    try { camera?.close() } catch (_: Throwable) {}
    camera = null
    try { imageReader?.close() } catch (_: Throwable) {}
    imageReader = null
    try { previewSurface?.release() } catch (_: Throwable) {}
    previewSurface = null
  }

  private fun emitError(code: String, message: String) = emitEvent("onError", mapOf("code" to code, "message" to message, "recoverable" to true))
  private fun emitState(state: String, isRecording: Boolean, timestampMs: Long = System.currentTimeMillis()) =
    emitEvent("onStateChange", mapOf("state" to state, "isRecording" to isRecording, "timestampMs" to timestampMs))
  private fun emitEvent(name: String, payload: Map<String, Any?>) { HoopsCameraEventSink.dispatch?.invoke(name, payload) }
}

private object HoopsCameraEventSink {
  @Volatile var dispatch: ((String, Map<String, Any?>) -> Unit)? = null
}

/** Reflection keeps HoopsCamera decoupled from the WebRTC React package API. */
private object AndroidWebRTCFrameBridge {
  private fun method(name: String, vararg types: Class<*>): Method? = try {
    Class.forName("com.oney.WebRTCModule.WebRTCModule").getMethod(name, *types)
  } catch (_: Throwable) { null }

  fun isAvailable(): Boolean =
    method("setHoopsCameraVideoCaptureStarted", Boolean::class.javaPrimitiveType!!) != null &&
      method("submitHoopsCameraVideoFrame", VideoFrame::class.java) != null

  fun setCaptureStarted(started: Boolean): Boolean = try {
    method("setHoopsCameraVideoCaptureStarted", Boolean::class.javaPrimitiveType!!)
      ?.invoke(null, started) as? Boolean ?: false
  } catch (error: Throwable) {
    Log.w(TAG, "WebRTC external-frame bridge rejected capture state.", error)
    false
  }

  fun submit(frame: VideoFrame): Boolean = try {
    method("submitHoopsCameraVideoFrame", VideoFrame::class.java)?.invoke(null, frame) as? Boolean ?: false
  } catch (error: Throwable) {
    Log.w(TAG, "WebRTC external-frame bridge rejected a camera frame.", error)
    false
  }
}
