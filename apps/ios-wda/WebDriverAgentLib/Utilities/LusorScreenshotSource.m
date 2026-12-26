#import "LusorScreenshotSource.h"

#include <stdatomic.h>

@import UniformTypeIdentifiers;

#import <CoreVideo/CoreVideo.h>
#import <ImageIO/ImageIO.h>
#import <QuartzCore/QuartzCore.h>

#import "FBLogger.h"
#import "FBScreenshot.h"
#import "lusor_ios_runner.h"
#import "XCUIScreen.h"

NSErrorDomain const LusorScreenshotSourceErrorDomain = @"ai.lusor.capture.screenshot";

// A screenshot round trip through the XCTest daemon costs tens of
// milliseconds; log noise is capped so a persistently failing source reports
// itself without flooding the runner log.
static const NSUInteger LusorScreenshotFailureLogInterval = 30;
// Matches FBMjpegServer's streaming frame timeout. A streaming source wants a
// dropped frame, not a stalled one, and this also bounds how long the
// synchronous first frame in -startWithError: can block its caller.
static const NSTimeInterval LusorScreenshotFrameTimeout = 1.0;

@interface LusorScreenshotSource ()
@property (nonatomic, readonly) dispatch_queue_t queue;
@property (nonatomic, readonly) NSUInteger fps;
@property (nonatomic, readonly) CGFloat compressionQuality;
@property (nonatomic, readonly) long long screenID;
@end

@implementation LusorScreenshotSource
{
  void *_pipeline;
  atomic_bool _stopped;
  // Nesting depth of -suspend; the capture loop skips frames while positive.
  atomic_int _suspended;
  // Telemetry: written on _queue, read from the session's queue, so atomic.
  atomic_ullong _deliveredFrames;
  atomic_ullong _failedFrames;
  atomic_ullong _lastWidth;
  atomic_ullong _lastHeight;
  // Owned by _queue only.
  CVPixelBufferPoolRef _pool;
  size_t _poolWidth;
  size_t _poolHeight;
  CFTimeInterval _startedAt;
  NSUInteger _tick;
}

- (instancetype)initWithPipeline:(void *)pipeline
                             fps:(NSUInteger)fps
              compressionQuality:(CGFloat)compressionQuality
{
  NSParameterAssert(NULL != pipeline);
  if ((self = [super init])) {
    _pipeline = pipeline;
    _fps = MAX((NSUInteger)1, fps);
    _compressionQuality = MIN(MAX(compressionQuality, (CGFloat)0.1), (CGFloat)1.0);
    // Resolved once, as FBMjpegServer does: the capture loop then makes the
    // screenshot request directly, without the PNG re-encode that
    // +takeInOriginalResolutionWithQuality: performs on every frame.
    _screenID = [XCUIScreen.mainScreen displayID];
    _queue = dispatch_queue_create("ai.lusor.capture.screenshot", DISPATCH_QUEUE_SERIAL);
    dispatch_set_target_queue(_queue, dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0));
    atomic_init(&_stopped, false);
    atomic_init(&_suspended, 0);
    atomic_init(&_deliveredFrames, 0);
    atomic_init(&_failedFrames, 0);
    atomic_init(&_lastWidth, 0);
    atomic_init(&_lastHeight, 0);
  }
  return self;
}

- (BOOL)startWithError:(NSError **)error
{
  __block NSError *firstFrameError = nil;
  dispatch_sync(self.queue, ^{
    self->_startedAt = CACurrentMediaTime();
    self->_tick = 0;
    // Prove the source before reporting success: a screenshot failure here is
    // a start failure the caller can surface, not a silently dead stream.
    [self captureFrameWithError:&firstFrameError];
  });
  if (nil != firstFrameError) {
    if (nil != error) {
      *error = firstFrameError;
    }
    return NO;
  }
  dispatch_async(self.queue, ^{
    [self scheduleNextFrame];
  });
  return YES;
}

- (void)stop
{
  if (atomic_exchange(&_stopped, true)) {
    return;
  }
  // Drains any in-flight capture. Once this returns no block can still be
  // inside the pipeline, so the owner may destroy the handle.
  dispatch_sync(self.queue, ^{
    [self releasePool];
  });
}

- (void)suspend
{
  atomic_fetch_add(&_suspended, 1);
  if (atomic_load(&_stopped)) {
    return;
  }
  // Waits out a capture already inside the screenshot request (bounded by
  // LusorScreenshotFrameTimeout); every later tick sees the flag and skips.
  // The empty block runs only after the in-flight one, and a pending
  // dispatch_after is not on the queue yet, so this never waits a frame
  // interval.
  dispatch_sync(self.queue, ^{});
}

- (void)resume
{
  // Never below zero, so an unmatched resume cannot pre-pay a later suspend.
  int depth = atomic_load(&_suspended);
  while (depth > 0 && !atomic_compare_exchange_weak(&_suspended, &depth, depth - 1)) {
  }
}

// Safe on any thread: by the time the last reference goes the owner has
// already stopped the source, so -stop returns without touching the queue.
- (void)dealloc
{
  [self stop];
}

- (NSUInteger)deliveredFrameCount
{
  return (NSUInteger)atomic_load(&_deliveredFrames);
}

- (NSUInteger)failedFrameCount
{
  return (NSUInteger)atomic_load(&_failedFrames);
}

- (CGSize)lastFrameSize
{
  return CGSizeMake((CGFloat)atomic_load(&_lastWidth), (CGFloat)atomic_load(&_lastHeight));
}

#pragma mark - Capture loop

/// Runs on _queue. A slow capture simply runs the next one back to back
/// rather than piling up timer ticks; a fast one waits out the interval.
- (void)scheduleNextFrame
{
  if (atomic_load(&_stopped)) {
    return;
  }
  NSTimeInterval interval = 1.0 / (NSTimeInterval)self.fps;
  CFTimeInterval nextFireAt = _startedAt + (CFTimeInterval)_tick * interval;
  CFTimeInterval delay = MAX((CFTimeInterval)0, nextFireAt - CACurrentMediaTime());
  __weak __typeof(self) weakSelf = self;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delay * NSEC_PER_SEC)), self.queue, ^{
    __strong __typeof(weakSelf) strongSelf = weakSelf;
    if (nil == strongSelf || atomic_load(&strongSelf->_stopped)) {
      return;
    }
    if (atomic_load(&strongSelf->_suspended) > 0) {
      // Accessibility work owns the XCTest channel: skip this frame, keep the
      // cadence (the tick still advances) and look again at the next one.
      strongSelf->_tick += 1;
      [strongSelf scheduleNextFrame];
      return;
    }
    NSError *frameError = nil;
    if (![strongSelf captureFrameWithError:&frameError] && nil != frameError) {
      NSUInteger failures = strongSelf.failedFrameCount;
      if (1 == failures || 0 == failures % LusorScreenshotFailureLogInterval) {
        [FBLogger logFmt:@"Lusor screenshot capture failed (%lu total): %@",
         (unsigned long)failures, frameError.localizedDescription];
      }
    }
    [strongSelf scheduleNextFrame];
  });
}

- (BOOL)captureFrameWithError:(NSError **)error
{
  _tick += 1;
  NSError *screenshotError = nil;
  // JPEG at the session's requested quality: the transfer and decode are
  // cheaper than PNG and the encoder re-compresses anyway. This entry point
  // honours the normalized 0..1 quality, which the coarse
  // +takeInOriginalResolutionWithQuality: enum cannot express.
  NSData *encoded = [FBScreenshot takeInOriginalResolutionWithScreenID:self.screenID
                                                    compressionQuality:self.compressionQuality
                                                                   uti:UTTypeJPEG
                                                               timeout:LusorScreenshotFrameTimeout
                                                                 error:&screenshotError];
  if (nil == encoded || 0 == encoded.length) {
    atomic_fetch_add(&_failedFrames, 1);
    return [self fail:error
              message:screenshotError.localizedDescription ?: @"The XCTest screenshot request returned no data"];
  }

  CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)encoded, NULL);
  if (NULL == source) {
    atomic_fetch_add(&_failedFrames, 1);
    return [self fail:error message:@"The screenshot data could not be opened as an image"];
  }
  NSDictionary *decodeOptions = @{(__bridge NSString *)kCGImageSourceShouldCache: @NO};
  CGImageRef image = CGImageSourceCreateImageAtIndex(source, 0, (__bridge CFDictionaryRef)decodeOptions);
  CFRelease(source);
  if (NULL == image) {
    atomic_fetch_add(&_failedFrames, 1);
    return [self fail:error message:@"The screenshot data could not be decoded"];
  }

  size_t width = CGImageGetWidth(image);
  size_t height = CGImageGetHeight(image);
  CVPixelBufferRef pixelBuffer = [self pooledPixelBufferWithWidth:width height:height];
  if (NULL == pixelBuffer) {
    CGImageRelease(image);
    atomic_fetch_add(&_failedFrames, 1);
    return [self fail:error message:@"A pixel buffer for the captured frame could not be allocated"];
  }

  BOOL drawn = [self drawImage:image intoPixelBuffer:pixelBuffer width:width height:height];
  CGImageRelease(image);
  if (!drawn) {
    CVPixelBufferRelease(pixelBuffer);
    atomic_fetch_add(&_failedFrames, 1);
    return [self fail:error message:@"The captured frame could not be drawn into its pixel buffer"];
  }

  // Absolute host-clock microseconds, NOT microseconds since this source
  // started. CACurrentMediaTime is monotonic and shared across sources, so a
  // consumer that outlives one capture never sees the timeline jump backwards
  // when the next one starts; a source-relative epoch would restart at zero on
  // every start.
  uint64_t ptsUs = (uint64_t)(CACurrentMediaTime() * 1000000.0);
  lusor_broadcast_pipeline_push_video_frame(_pipeline, pixelBuffer, ptsUs);
  CVPixelBufferRelease(pixelBuffer);

  atomic_fetch_add(&_deliveredFrames, 1);
  atomic_store(&_lastWidth, (unsigned long long)width);
  atomic_store(&_lastHeight, (unsigned long long)height);
  return YES;
}

- (BOOL)drawImage:(CGImageRef)image
  intoPixelBuffer:(CVPixelBufferRef)pixelBuffer
            width:(size_t)width
           height:(size_t)height
{
  if (kCVReturnSuccess != CVPixelBufferLockBaseAddress(pixelBuffer, 0)) {
    return NO;
  }
  CGColorSpaceRef colorSpace = CGColorSpaceCreateDeviceRGB();
  CGContextRef context = CGBitmapContextCreate(CVPixelBufferGetBaseAddress(pixelBuffer),
                                               width,
                                               height,
                                               8,
                                               CVPixelBufferGetBytesPerRow(pixelBuffer),
                                               colorSpace,
                                               kCGImageAlphaNoneSkipFirst | kCGBitmapByteOrder32Little);
  CGColorSpaceRelease(colorSpace);
  if (NULL == context) {
    CVPixelBufferUnlockBaseAddress(pixelBuffer, 0);
    return NO;
  }
  CGContextDrawImage(context, CGRectMake(0, 0, (CGFloat)width, (CGFloat)height), image);
  CGContextRelease(context);
  CVPixelBufferUnlockBaseAddress(pixelBuffer, 0);
  return YES;
}

#pragma mark - Pixel buffer pool

/// Recycles buffers instead of allocating per frame, and rebuilds only when
/// the native geometry changes (rotation), which the encoder mirrors with a
/// fresh parameter set and key frame.
- (nullable CVPixelBufferRef)pooledPixelBufferWithWidth:(size_t)width height:(size_t)height
{
  if (0 == width || 0 == height) {
    return NULL;
  }
  if (NULL == _pool || width != _poolWidth || height != _poolHeight) {
    [self releasePool];
    NSDictionary *attributes = @{
      (__bridge NSString *)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA),
      (__bridge NSString *)kCVPixelBufferWidthKey: @(width),
      (__bridge NSString *)kCVPixelBufferHeightKey: @(height),
      (__bridge NSString *)kCVPixelBufferIOSurfacePropertiesKey: @{},
      (__bridge NSString *)kCVPixelBufferCGBitmapContextCompatibilityKey: @YES,
    };
    CVPixelBufferPoolRef pool = NULL;
    if (kCVReturnSuccess != CVPixelBufferPoolCreate(kCFAllocatorDefault,
                                                    NULL,
                                                    (__bridge CFDictionaryRef)attributes,
                                                    &pool) || NULL == pool) {
      return NULL;
    }
    _pool = pool;
    _poolWidth = width;
    _poolHeight = height;
    [FBLogger logFmt:@"Lusor screenshot source capturing at native %zux%zu", width, height];
  }

  CVPixelBufferRef pixelBuffer = NULL;
  if (kCVReturnSuccess != CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, _pool, &pixelBuffer)) {
    return NULL;
  }
  return pixelBuffer;
}

- (void)releasePool
{
  if (NULL != _pool) {
    CVPixelBufferPoolRelease(_pool);
    _pool = NULL;
  }
  _poolWidth = 0;
  _poolHeight = 0;
}

- (BOOL)fail:(NSError **)error message:(NSString *)message
{
  if (nil != error) {
    *error = [NSError errorWithDomain:LusorScreenshotSourceErrorDomain
                                 code:1
                             userInfo:@{NSLocalizedDescriptionKey: message}];
  }
  return NO;
}

@end
