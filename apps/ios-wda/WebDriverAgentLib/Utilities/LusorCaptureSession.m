#import "LusorCaptureSession.h"

#include <math.h>
#include <string.h>

#import "FBLogger.h"
#import "lusor_ios_runner.h"
#import "LusorScreenshotSource.h"

NSErrorDomain const LusorCaptureSessionErrorDomain = @"ai.lusor.capture.session";

// Device-loopback port for the silent source, forwarded by the desktop tunnel.
//
// It is deliberately NOT the ReplayKit extension's 9300/9301: that extension
// binds those from its own process with compiled-in constants, so sharing a
// number would make a live broadcast and a live screenshot capture contend for
// one socket — whichever started second would fail to bind, and a teardown on
// either side would close a listener it does not own. One port each keeps the
// two surfaces independent.
static const NSUInteger LusorCaptureDefaultVideoPort = 9302;
static const NSUInteger LusorCaptureReservedBroadcastVideoPort = 9300;
static const NSUInteger LusorCaptureReservedBroadcastAudioPort = 9301;
// Measured on-device: frame rate is flat across an 8x bitrate range, so the
// cap is the bandwidth lever and 15 fps is what the screenshot path sustains
// at native resolution. Adaptive bitrate is not implemented; this is a fixed,
// explicitly requested cap.
static const NSUInteger LusorCaptureDefaultFps = 15;
static const NSUInteger LusorCaptureMinimumFps = 1;
static const NSUInteger LusorCaptureMaximumFps = 30;
static const NSUInteger LusorCaptureDefaultBitrate = 800 * 1000;
static const NSUInteger LusorCaptureMinimumBitrate = 200 * 1000;
static const NSUInteger LusorCaptureMaximumBitrate = 8 * 1000 * 1000;
static const NSUInteger LusorCaptureMinimumPort = 1024;
static const NSUInteger LusorCaptureMaximumPort = 65535;
static const CGFloat LusorCaptureDefaultQuality = 0.8;
static const CGFloat LusorCaptureMinimumQuality = 0.1;
static const CGFloat LusorCaptureMaximumQuality = 1.0;

/// The fully parsed, fully validated request. Nothing in the session is
/// touched until one of these exists, which is what lets a rejected option
/// leave a live capture exactly as the status described it.
typedef struct {
  NSUInteger fps;
  NSUInteger bitrate;
  NSUInteger videoPort;
  CGFloat quality;
} LusorCaptureOptions;

/// Runs `block` with the session's state ownership, which is the **main
/// queue**.
///
/// WDA serves every route on the main queue (`FBWebServer -startHTTPServer`,
/// `setRouteQueue:dispatch_get_main_queue()`), so route calls are already
/// serialised there and this is free for them. An off-main caller joins the
/// same queue rather than racing the state. Nothing here pumps a run loop or
/// drives UIKit, so there is no re-entrancy to guard against: the capture loop
/// itself lives on the source's own serial queue.
static void LusorCaptureRunOnMain(dispatch_block_t block)
{
  if (NSThread.isMainThread) {
    block();
    return;
  }
  dispatch_sync(dispatch_get_main_queue(), block);
}

@implementation LusorCaptureSession
{
  // All of the following are owned by the main queue.
  NSString *_sessionIdentifier;
  BOOL _active;
  void *_pipeline;
  LusorScreenshotSource *_screenshotSource;
  NSUInteger _videoPort;
  NSUInteger _fps;
  NSUInteger _bitrate;
  CGFloat _quality;
  // Open -beginAccessibilityWork brackets.
  NSUInteger _accessibilityWork;
}

+ (instancetype)sharedSession
{
  static LusorCaptureSession *session;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    session = [self new];
  });
  return session;
}

- (instancetype)init
{
  if ((self = [super init])) {
    _videoPort = LusorCaptureDefaultVideoPort;
    _fps = LusorCaptureDefaultFps;
    _bitrate = LusorCaptureDefaultBitrate;
    _quality = LusorCaptureDefaultQuality;
  }
  return self;
}

#pragma mark - Control surface

- (BOOL)startWithOptions:(nullable NSDictionary<NSString *, id> *)options
                   error:(NSError **)error
{
  __block BOOL result = NO;
  __block NSError *failure = nil;
  LusorCaptureRunOnMain(^{
    result = [self startOnMainWithOptions:options error:&failure];
  });
  if (!result && nil != error) {
    *error = failure;
  }
  return result;
}

- (BOOL)stopWithError:(NSError **)error
{
  (void)error;
  LusorCaptureRunOnMain(^{
    [self endSessionOnMain];
  });
  return YES;
}

- (void)beginAccessibilityWork
{
  LusorCaptureRunOnMain(^{
    self->_accessibilityWork += 1;
    [self->_screenshotSource suspend];
  });
}

- (void)endAccessibilityWork
{
  LusorCaptureRunOnMain(^{
    if (0 == self->_accessibilityWork) {
      return;
    }
    self->_accessibilityWork -= 1;
    [self->_screenshotSource resume];
  });
}

- (NSDictionary<NSString *, id> *)statusDictionary
{
  __block NSDictionary<NSString *, id> *status = nil;
  LusorCaptureRunOnMain(^{
    status = [self statusDictionaryOnMain];
  });
  return status;
}

#pragma mark - Transitions (all on the main queue)

- (BOOL)startOnMainWithOptions:(nullable NSDictionary<NSString *, id> *)options
                         error:(NSError **)error
{
  // A session that is not capturing is over, even if its identifier survived a
  // failed transition: the next start gets a fresh identity and may pick a
  // different port.
  BOOL isNewSession = (nil == _sessionIdentifier || !_active);

  // Parse and validate everything first. Until this returns YES nothing has
  // been bound, torn down, or recorded.
  LusorCaptureOptions requested;
  if (![self parseOptions:options into:&requested error:error]) {
    return NO;
  }
  if (!isNewSession && ![self acceptLiveChange:requested error:error]) {
    return NO;
  }

  if (_active) {
    // Live session: apply the requested bitrate to the running encoder rather
    // than restarting the stream. Every other option was already refused
    // above, so nothing here can report a value the source is not using.
    _bitrate = requested.bitrate;
    if (NULL != _pipeline) {
      lusor_broadcast_pipeline_set_video_bitrate(_pipeline, (uint32_t)_bitrate);
    }
    return YES;
  }

  _fps = requested.fps;
  _bitrate = requested.bitrate;
  _quality = requested.quality;
  _videoPort = requested.videoPort;
  _sessionIdentifier = NSUUID.UUID.UUIDString;
  return [self startScreenshotOnMainWithError:error];
}

- (BOOL)startScreenshotOnMainWithError:(NSError **)error
{
  [self teardownScreenshotOnMain];

  if (2 != lusor_broadcast_pipeline_abi_version()) {
    return [self abortOnMainWithError:error
                                 code:LusorCaptureSessionErrorCodePipeline
                              message:@"The embedded capture pipeline has an incompatible ABI"];
  }

  LusorBroadcastConfig config = {
    .video_port = (uint16_t)_videoPort,
    // The silent source carries no audio, so no audio listener is bound.
    .audio_port = 0,
    // Native capture: any dimension mismatch on this path costs an
    // un-accelerated resize, so the encoder adopts the device geometry and is
    // rebuilt with fresh parameter sets on rotation.
    .width = 0,
    .height = 0,
    .fps = (uint32_t)_fps,
    .video_bitrate = (uint32_t)_bitrate,
    .audio_bitrate = 0,
  };
  char failure[256] = {0};
  void *pipeline = lusor_broadcast_pipeline_create(&config, failure, sizeof(failure));
  if (NULL == pipeline) {
    // Includes a port already in use: the bind fails and is reported, and
    // nothing tries to displace whoever holds it.
    NSString *reason = strlen(failure) > 0 ? @(failure) : @"the encoder or its loopback listener could not start";
    return [self abortOnMainWithError:error
                                 code:LusorCaptureSessionErrorCodePipeline
                              message:[NSString stringWithFormat:@"The capture pipeline could not start: %@", reason]];
  }

  LusorScreenshotSource *screenshotSource = [[LusorScreenshotSource alloc] initWithPipeline:pipeline
                                                                                        fps:_fps
                                                                         compressionQuality:_quality];
  NSError *sourceError = nil;
  if (![screenshotSource startWithError:&sourceError]) {
    lusor_broadcast_pipeline_destroy(pipeline);
    return [self abortOnMainWithError:error
                                 code:LusorCaptureSessionErrorCodeSource
                              message:sourceError.localizedDescription ?: @"The screenshot source could not start"];
  }
  // The native encoder is built from the first frame's geometry, which the
  // start above has already delivered. Without it the session would look
  // healthy while producing nothing.
  if (!lusor_broadcast_pipeline_has_video_encoder(pipeline)) {
    [screenshotSource stop];
    lusor_broadcast_pipeline_destroy(pipeline);
    return [self abortOnMainWithError:error
                                 code:LusorCaptureSessionErrorCodePipeline
                              message:@"The hardware encoder could not be configured for the device's capture geometry"];
  }

  // A capture that starts inside an open accessibility bracket owes the
  // bracket one pause per level, so the matching ends release it.
  for (NSUInteger level = 0; level < _accessibilityWork; level++) {
    [screenshotSource suspend];
  }
  _pipeline = pipeline;
  _screenshotSource = screenshotSource;
  _active = YES;
  [FBLogger logFmt:@"Lusor capture session %@ streaming from the screenshot source (h264 :%lu, %lu fps, %lu bps)",
   _sessionIdentifier, (unsigned long)_videoPort, (unsigned long)_fps, (unsigned long)_bitrate];
  return YES;
}

/// Stops the capture loop before the pipeline it borrows is destroyed.
/// -stop is synchronous, so no frame can be in flight when the handle goes.
/// Only this session's own handle is touched; nothing else on the device owns
/// a listener this can close.
- (void)teardownScreenshotOnMain
{
  [_screenshotSource stop];
  _screenshotSource = nil;
  if (NULL != _pipeline) {
    lusor_broadcast_pipeline_destroy(_pipeline);
    _pipeline = NULL;
  }
}

- (void)endSessionOnMain
{
  [self teardownScreenshotOnMain];
  _active = NO;
  _sessionIdentifier = nil;
}

- (BOOL)abortOnMainWithError:(NSError **)error
                        code:(LusorCaptureSessionErrorCode)code
                     message:(NSString *)message
{
  _active = NO;
  _sessionIdentifier = nil;
  return [self fail:error code:code message:message];
}

#pragma mark - Status and options

- (NSDictionary<NSString *, id> *)statusDictionaryOnMain
{
  CGSize frameSize = _screenshotSource.lastFrameSize;
  return @{
    @"sessionId": _sessionIdentifier ?: [NSNull null],
    @"state": _active ? @"capturing" : @"idle",
    @"source": _active ? @"screenshot" : @"none",
    @"video": @{
      @"codec": @"h264",
      @"framing": @"scrcpy",
      @"port": @(_videoPort),
      @"fps": @(_fps),
      @"bitrate": @(_bitrate),
      @"quality": @(_quality),
      @"resolution": @"native",
      @"width": @((NSInteger)frameSize.width),
      @"height": @((NSInteger)frameSize.height),
      @"frames": @(_screenshotSource.deliveredFrameCount),
      @"pausedForAccessibility": @(_accessibilityWork > 0),
      @"failedFrames": @(_screenshotSource.failedFrameCount),
    },
    @"audio": @{
      @"available": @NO,
      @"reason": @"the silent screenshot source carries no audio and binds no audio listener",
    },
  };
}

/// A JSON number, and specifically not a JSON boolean.
///
/// `true`/`false` are decoded as `__NSCFBoolean`, a CoreFoundation boolean
/// bridged as an `NSNumber` subclass, so `isKindOfClass:NSNumber.class` on its
/// own admits `{"fps": true}` as the number 1 and would start a capture the
/// caller never asked for. CoreFoundation type identity is the separation that
/// holds: `objCType` reports 'c' for a boolean *and* for a small integer, so
/// testing the encoding would reject legitimate numbers.
static BOOL LusorCaptureIsNumberNotBoolean(id value)
{
  return [value isKindOfClass:NSNumber.class]
      && CFBooleanGetTypeID() != CFGetTypeID((__bridge CFTypeRef)value);
}

/// Reads every recognised option into `parsed`, defaulting to the session's
/// current values, and rejects anything it cannot honour exactly.
///
/// Out-of-range values are refused rather than clamped. Clamping a port would
/// silently move a capture onto a number the caller never asked for —
/// including, in the worst case, one the ReplayKit extension owns — and
/// clamping a rate would report a capture configuration the caller did not
/// request. Neither is worth the convenience.
- (BOOL)parseOptions:(nullable NSDictionary<NSString *, id> *)options
                into:(LusorCaptureOptions *)parsed
               error:(NSError **)error
{
  LusorCaptureOptions result = {
    .fps = _fps,
    .bitrate = _bitrate,
    .videoPort = _videoPort,
    .quality = _quality,
  };
  if (![self integerOption:options
                       key:@"fps"
                  fallback:_fps
                   minimum:LusorCaptureMinimumFps
                   maximum:LusorCaptureMaximumFps
                     value:&result.fps
                     error:error]) {
    return NO;
  }
  if (![self integerOption:options
                       key:@"bitrate"
                  fallback:_bitrate
                   minimum:LusorCaptureMinimumBitrate
                   maximum:LusorCaptureMaximumBitrate
                     value:&result.bitrate
                     error:error]) {
    return NO;
  }
  if (![self integerOption:options
                       key:@"video_port"
                  fallback:_videoPort
                   minimum:LusorCaptureMinimumPort
                   maximum:LusorCaptureMaximumPort
                     value:&result.videoPort
                     error:error]) {
    return NO;
  }
  if (LusorCaptureReservedBroadcastVideoPort == result.videoPort ||
      LusorCaptureReservedBroadcastAudioPort == result.videoPort) {
    return [self fail:error
                 code:LusorCaptureSessionErrorCodeInvalidOption
              message:[NSString stringWithFormat:@"'video_port' %lu is reserved for the ReplayKit broadcast extension (%lu/%lu); the silent source must not contend for it",
                       (unsigned long)result.videoPort,
                       (unsigned long)LusorCaptureReservedBroadcastVideoPort,
                       (unsigned long)LusorCaptureReservedBroadcastAudioPort]];
  }
  id requestedQuality = options[@"quality"];
  if (nil != requestedQuality) {
    if (!LusorCaptureIsNumberNotBoolean(requestedQuality)) {
      return [self fail:error
                   code:LusorCaptureSessionErrorCodeInvalidOption
                message:@"'quality' must be a number between 0.1 and 1.0"];
    }
    double value = [requestedQuality doubleValue];
    if (!isfinite(value) || value < LusorCaptureMinimumQuality || value > LusorCaptureMaximumQuality) {
      return [self fail:error
                   code:LusorCaptureSessionErrorCodeInvalidOption
                message:[NSString stringWithFormat:@"'quality' must be between %.1f and %.1f", LusorCaptureMinimumQuality, LusorCaptureMaximumQuality]];
    }
    result.quality = (CGFloat)value;
  }
  *parsed = result;
  return YES;
}

/// Only the bitrate is retargetable on a running encoder. The frame rate
/// belongs to the capture loop, the JPEG quality to the screenshot request and
/// the port to a bound listener: none of the three can change without tearing
/// the stream down, so accepting them on a live session and reporting the new
/// number would describe a capture nobody is performing.
- (BOOL)acceptLiveChange:(LusorCaptureOptions)requested error:(NSError **)error
{
  if (requested.fps != _fps) {
    return [self rejectLiveChange:@"fps" error:error];
  }
  // Finer than any quality difference the JPEG encoder can act on, so a client
  // that echoes back the value it was given is never told it changed it.
  if (fabs((double)requested.quality - (double)_quality) > 0.0001) {
    return [self rejectLiveChange:@"quality" error:error];
  }
  if (requested.videoPort != _videoPort) {
    return [self rejectLiveChange:@"video_port" error:error];
  }
  return YES;
}

- (BOOL)rejectLiveChange:(NSString *)key error:(NSError **)error
{
  return [self fail:error
               code:LusorCaptureSessionErrorCodeLiveOptionChange
            message:[NSString stringWithFormat:@"'%@' cannot change on a live capture session; stop the session first. Only 'bitrate' is applied to a running screenshot encoder", key]];
}

/// A recognised integer option: present or absent, never coerced. A string, a
/// fractional number or a value outside the range fails — a cast would turn
/// 9300.4 into the extension's port and a clamp would turn 80 into 1024.
- (BOOL)integerOption:(nullable NSDictionary<NSString *, id> *)options
                  key:(NSString *)key
             fallback:(NSUInteger)fallback
              minimum:(NSUInteger)minimum
              maximum:(NSUInteger)maximum
                value:(NSUInteger *)value
                error:(NSError **)error
{
  id requested = options[key];
  if (nil == requested) {
    *value = fallback;
    return YES;
  }
  if (!LusorCaptureIsNumberNotBoolean(requested)) {
    return [self fail:error
                 code:LusorCaptureSessionErrorCodeInvalidOption
              message:[NSString stringWithFormat:@"'%@' must be an integer between %lu and %lu",
                       key, (unsigned long)minimum, (unsigned long)maximum]];
  }
  NSNumber *number = (NSNumber *)requested;
  // A JSON number arrives as a double even when it is written without a
  // fractional part, so the integrality test is on the value, not the type.
  double raw = number.doubleValue;
  if (!isfinite(raw) || raw != floor(raw)) {
    return [self fail:error
                 code:LusorCaptureSessionErrorCodeInvalidOption
              message:[NSString stringWithFormat:@"'%@' must be a whole number, not %@", key, number]];
  }
  if (raw < (double)minimum || raw > (double)maximum) {
    return [self fail:error
                 code:LusorCaptureSessionErrorCodeInvalidOption
              message:[NSString stringWithFormat:@"'%@' must be between %lu and %lu, not %@",
                       key, (unsigned long)minimum, (unsigned long)maximum, number]];
  }
  *value = (NSUInteger)raw;
  return YES;
}

- (BOOL)fail:(NSError **)error code:(LusorCaptureSessionErrorCode)code message:(NSString *)message
{
  if (nil != error) {
    *error = [NSError errorWithDomain:LusorCaptureSessionErrorDomain
                                 code:code
                             userInfo:@{NSLocalizedDescriptionKey: message}];
  }
  return NO;
}

@end
