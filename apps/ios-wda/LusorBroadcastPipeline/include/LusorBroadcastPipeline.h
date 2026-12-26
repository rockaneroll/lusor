#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __APPLE__
#include <CoreMedia/CoreMedia.h>
#include <CoreVideo/CoreVideo.h>
#else
#ifndef LUSOR_BROADCAST_COREMEDIA_TYPES_DEFINED
#define LUSOR_BROADCAST_COREMEDIA_TYPES_DEFINED
typedef void *CMSampleBufferRef;
typedef void *CVPixelBufferRef;
typedef struct CMTime {
  int64_t value;
  int32_t timescale;
  uint32_t flags;
  int64_t epoch;
} CMTime;
#endif
#endif

#ifdef __cplusplus
extern "C" {
#endif

/// `width`/`height` of zero select native capture: the encoder adopts the
/// geometry of the first frame and is rebuilt (fresh parameter sets and key
/// frame) whenever it changes. Both positive select fit mode: the frame's own
/// aspect ratio inside a box of that long and short side, turned to the
/// frame's orientation, never upscaled, also rebuilt when the frame geometry
/// changes (a portrait 1179x2556 frame in 1280x720 encodes as 590x1280).
/// `audio_port` of zero starts no audio listener.
#ifndef LUSOR_BROADCAST_CONFIG_DEFINED
#define LUSOR_BROADCAST_CONFIG_DEFINED
typedef struct LusorBroadcastConfig {
  uint16_t video_port;
  uint16_t audio_port;
  uint32_t width;
  uint32_t height;
  uint32_t fps;
  uint32_t video_bitrate;
  uint32_t audio_bitrate;
} LusorBroadcastConfig;
#endif

uint32_t lusor_broadcast_pipeline_abi_version(void);
/// Where the pipeline's diagnostics go. The handler receives a
/// NUL-terminated message, valid only for the call, possibly on a capture
/// thread. NULL, the default, discards them.
void lusor_broadcast_set_log_handler(void (*handler)(const char *message));
/// Returns NULL on failure and, when `error_out` is non-NULL, writes a
/// NUL-terminated reason (refused `USE_IP`, bind conflict, codec setup) truncated to
/// `error_capacity` bytes.
void *lusor_broadcast_pipeline_create(const LusorBroadcastConfig *config,
                                      char *error_out,
                                      size_t error_capacity);
void lusor_broadcast_pipeline_destroy(void *pipeline);
/// Relays `USE_IP:port` to `127.0.0.1:port` for the process lifetime so the
/// broadcast extension's loopback listener is reachable over the Wi-Fi tunnel.
/// Idempotent. 1 = running, 0 = not needed (this process binds loopback),
/// -1 = `USE_IP` refused or bind failed (reason in `error_out`; a later call
/// retries).
int32_t lusor_broadcast_loopback_relay_start(uint16_t port,
                                             char *error_out,
                                             size_t error_capacity);
/// Writes the address the runner's listeners bind into `address_out` as a
/// NUL-terminated string and returns true: 127.0.0.1 unless `USE_IP` names
/// loopback or an address held only by up point-to-point interfaces without
/// broadcast. Returns false, with the reason in `error_out`, when `USE_IP` is
/// refused or the address does not fit.
bool lusor_broadcast_listen_address(char *address_out,
                                    size_t address_capacity,
                                    char *error_out,
                                    size_t error_capacity);
void lusor_broadcast_pipeline_set_paused(void *pipeline, bool paused);
/// False until the video encoder exists. In native mode that is after the
/// first frame: a caller that pushed one frame and still sees false knows the
/// hardware encoder could not be configured for the device's geometry.
bool lusor_broadcast_pipeline_has_video_encoder(void *pipeline);
/// Explicit bitrate control on a live session (average target + hard
/// one-second data-rate limit). Ignored when zero.
void lusor_broadcast_pipeline_set_video_bitrate(void *pipeline,
                                                uint32_t bitrate);
/// `arrival`: `CMClockGetTime(CMClockGetHostTimeClock())` read on
/// the first line of the sample callback, before any lock.
void lusor_broadcast_pipeline_push_video(void *pipeline,
                                         CMSampleBufferRef sample_buffer,
                                         uint64_t pts_us,
                                         CMTime arrival);
/// Push a frame that did not come from a capture callback (screenshot source).
void lusor_broadcast_pipeline_push_video_frame(void *pipeline,
                                               CVPixelBufferRef pixel_buffer,
                                               uint64_t pts_us);
void lusor_broadcast_pipeline_push_audio(void *pipeline,
                                         CMSampleBufferRef sample_buffer,
                                         uint64_t pts_us);

#ifdef __cplusplus
}
#endif
