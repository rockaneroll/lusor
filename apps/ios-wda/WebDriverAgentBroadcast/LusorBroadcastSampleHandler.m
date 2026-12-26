#import "LusorBroadcastSampleHandler.h"

#include <math.h>
#include <notify.h>
#include <string.h>
#include <unistd.h>
#import <CoreMedia/CoreMedia.h>
#import <os/log.h>

#import "lusor_ios_runner.h"

static NSString *const LusorBroadcastErrorDomain = @"ai.lusor.broadcast";

// Production defaults: H.264 fitted inside a 1280x720 box (the pipeline's fit
// mode keeps the frame's aspect ratio and orientation, so a portrait iPhone
// encodes as e.g. 590x1280 rather than a pillarboxed landscape canvas)
// at 15 fps and 2.5 Mbps (ample for ~0.75 MP; the bridge registers
// both as the stream's parameters), plus AAC app audio. Both streams use scrcpy's
// documented 12-byte packet framing and listen on device loopback: usbmux
// reaches them directly, and over Wi-Fi the runner relays its tunnel address
// to them (lusor_broadcast_loopback_relay_start).
static const LusorBroadcastConfig LusorBroadcastDefaults = {
  .video_port = 9300,
  .audio_port = 9301,
  .width = 1280,
  .height = 720,
  .fps = 15,
  .video_bitrate = 2500 * 1000,
  .audio_bitrate = 128 * 1000,
};

// The runner waits on this, not on `UIScreen.isCaptured`: while
// SpringBoard's picker overlay is up the runner's scene is deactivated and its
// capture flag only updates after the overlay closes, so a start always timed
// out and the late-start rollback then stopped the broadcast again. The state
// is this extension's pid while its loopback listeners serve a stream, 0
// otherwise. Same name in LusorBroadcastController.m.
static const char *const LusorBroadcastLiveNotification = "ai.lusor.broadcast.live";

static void LusorPublishLive(BOOL live)
{
  // The name's state lives only while someone holds a registration, so the
  // extension keeps its token for its whole lifetime.
  static int token = NOTIFY_TOKEN_INVALID;
  if (NOTIFY_TOKEN_INVALID == token &&
      NOTIFY_STATUS_OK != notify_register_check(LusorBroadcastLiveNotification, &token)) {
    token = NOTIFY_TOKEN_INVALID;
    return;
  }
  notify_set_state(token, live ? (uint64_t)getpid() : 0);
  notify_post(LusorBroadcastLiveNotification);
}

// The pipeline's diagnostics, public so a device log shows them.
static void LusorPipelineLog(const char *message)
{
  os_log(OS_LOG_DEFAULT, "Lusor ReplayKit pipeline: %{public}s", message);
}

@interface LusorBroadcastSampleHandler ()
@property (nonatomic, assign, nullable) void *pipeline;
@end

@implementation LusorBroadcastSampleHandler

- (void)broadcastStartedWithSetupInfo:(nullable NSDictionary<NSString *, NSObject *> *)setupInfo
{
  (void)setupInfo;
  if (lusor_broadcast_pipeline_abi_version() != 2) {
    [self finishWithMessage:@"The embedded Rust broadcast pipeline has an incompatible ABI"];
    return;
  }
  lusor_broadcast_set_log_handler(LusorPipelineLog);
  char failure[256] = {0};
  self.pipeline = lusor_broadcast_pipeline_create(&LusorBroadcastDefaults, failure, sizeof(failure));
  if (NULL == self.pipeline) {
    NSString *reason = strlen(failure) > 0
      ? @(failure)
      : @"the codecs or loopback listeners could not start";
    [self finishWithMessage:[NSString stringWithFormat:@"The Rust broadcast pipeline could not start: %@", reason]];
    return;
  }
  os_log(OS_LOG_DEFAULT, "Lusor ReplayKit pipeline started (H.264 :9300, AAC :9301)");
  LusorPublishLive(YES);
}

- (void)broadcastPaused
{
  if (NULL != self.pipeline) {
    lusor_broadcast_pipeline_set_paused(self.pipeline, true);
  }
}

- (void)broadcastResumed
{
  if (NULL != self.pipeline) {
    lusor_broadcast_pipeline_set_paused(self.pipeline, false);
  }
}

- (void)broadcastFinished
{
  [self tearDownPipeline];
}

- (void)processSampleBuffer:(CMSampleBufferRef)sampleBuffer
                   withType:(RPSampleBufferType)sampleBufferType
{
  // First, before any lock (including the property read below):
  // the sample's arrival on the host clock, which the secret hold compares
  // with the sample's presentation time.
  CMTime arrival = CMClockGetTime(CMClockGetHostTimeClock());
  void *pipeline = self.pipeline;
  if (NULL == pipeline || NULL == sampleBuffer) {
    return;
  }

  CMTime pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer);
  Float64 seconds = CMTIME_IS_NUMERIC(pts) ? CMTimeGetSeconds(pts) : 0;
  uint64_t ptsUs = isfinite(seconds) && seconds > 0
    ? (uint64_t)(seconds * 1000000.0)
    : 0;

  switch (sampleBufferType) {
    case RPSampleBufferTypeVideo:
      lusor_broadcast_pipeline_push_video(pipeline, sampleBuffer, ptsUs, arrival);
      break;
    case RPSampleBufferTypeAudioApp:
      lusor_broadcast_pipeline_push_audio(pipeline, sampleBuffer, ptsUs);
      break;
    case RPSampleBufferTypeAudioMic:
      // Privacy boundary: only audio produced by the app is streamed.
      break;
  }
}

- (void)dealloc
{
  [self tearDownPipeline];
}

- (void)tearDownPipeline
{
  void *pipeline = self.pipeline;
  self.pipeline = NULL;
  if (NULL != pipeline) {
    LusorPublishLive(NO);
    lusor_broadcast_pipeline_destroy(pipeline);
  }
}

- (void)finishWithMessage:(NSString *)message
{
  os_log_error(OS_LOG_DEFAULT, "Lusor ReplayKit failure: %{public}@", message);
  NSError *error = [NSError errorWithDomain:LusorBroadcastErrorDomain
                                       code:1
                                   userInfo:@{NSLocalizedDescriptionKey: message}];
  [self finishBroadcastWithError:error];
}

@end
