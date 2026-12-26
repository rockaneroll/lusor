/*
 * lusor_ios_runner.h - Unified C ABI header for liblusor_ios_runner.a.
 *
 * Exports three cohesive C surfaces from a single Rust static library
 * (avoiding duplicate Rust core/std symbols when linked into Xcode targets):
 *
 *   1. shared-adb-lib denylist core (lusor_ios_*)
 *   2. ReplayKit broadcast pipeline (lusor_broadcast_*)
 *   3. iOS runner logic (lusor_runner_*): route allowlist, runtime settings,
 *      secret masking, compressed accessibility tree, /state payload assembly,
 *      lusor-format structured-node formatting, and raw JSON response builders.
 *
 * Memory contract:
 *   - Static strings returned by lusor_ios_version() and lusor_runner_version()
 *     must NOT be freed.
 *   - Strings written to reason_out by lusor_ios_validate_field() or
 *     lusor_ios_validate_text() must be freed with lusor_ios_free_string().
 *   - Heap strings returned by lusor_runner_* functions (directly or via
 *     response_json_out) must be freed with lusor_runner_free_string().
 *   - Byte buffers returned by lusor_runner_secret_mask_utf8() must be freed
 *     with lusor_runner_free_bytes(ptr, out_len).
 */

#ifndef LUSOR_IOS_RUNNER_H
#define LUSOR_IOS_RUNNER_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __APPLE__
#include <CoreMedia/CoreMedia.h>
#include <CoreVideo/CoreVideo.h>
#else
#ifndef LUSOR_BROADCAST_COREMEDIA_TYPES_DEFINED
#define LUSOR_BROADCAST_COREMEDIA_TYPES_DEFINED
/* Host-side ABI-compatible declarations for non-Apple link verification. */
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

/* --------------------------------------------------------------------------
 * 1. Denylist core (re-exported from shared-adb-lib)
 * -------------------------------------------------------------------------- */

#ifndef LUSOR_IOS_OK
#define LUSOR_IOS_OK 0
#endif
#ifndef LUSOR_IOS_DENIED
#define LUSOR_IOS_DENIED 1
#endif
#ifndef LUSOR_IOS_INVALID_INPUT
#define LUSOR_IOS_INVALID_INPUT -1
#endif

const char *lusor_ios_version(void);
int lusor_ios_validate_verb(const char *verb);
int lusor_ios_validate_field(const char *field, char **reason_out);
int lusor_ios_validate_text(const char *text, char **reason_out);
void lusor_ios_free_string(char *s);

/* --------------------------------------------------------------------------
 * 2. ReplayKit broadcast pipeline (re-exported from lusor-broadcast-pipeline)
 * -------------------------------------------------------------------------- */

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
void lusor_broadcast_set_log_handler(void (*handler)(const char *message));
void *lusor_broadcast_pipeline_create(const LusorBroadcastConfig *config,
                                      char *error_out,
                                      size_t error_capacity);
void lusor_broadcast_pipeline_destroy(void *pipeline);
int32_t lusor_broadcast_loopback_relay_start(uint16_t port,
                                             char *error_out,
                                             size_t error_capacity);
bool lusor_broadcast_listen_address(char *address_out,
                                    size_t address_capacity,
                                    char *error_out,
                                    size_t error_capacity);
void lusor_broadcast_pipeline_set_paused(void *pipeline, bool paused);
bool lusor_broadcast_pipeline_has_video_encoder(void *pipeline);
void lusor_broadcast_pipeline_set_video_bitrate(void *pipeline,
                                                uint32_t bitrate);
void lusor_broadcast_pipeline_push_video(void *pipeline,
                                         CMSampleBufferRef sample_buffer,
                                         uint64_t pts_us,
                                         CMTime arrival);
void lusor_broadcast_pipeline_push_video_frame(void *pipeline,
                                               CVPixelBufferRef pixel_buffer,
                                               uint64_t pts_us);
void lusor_broadcast_pipeline_push_audio(void *pipeline,
                                         CMSampleBufferRef sample_buffer,
                                         uint64_t pts_us);

/* --------------------------------------------------------------------------
 * 3. Unified iOS runner logic (lusor-ios-runner)
 * -------------------------------------------------------------------------- */

/* Static crate version string (do NOT free). */
const char *lusor_runner_version(void);

/* Free any heap-allocated string returned by a lusor_runner_* function. Null-safe. */
void lusor_runner_free_string(char *s);

/* Free a byte buffer returned by lusor_runner_secret_mask_utf8(). Null-safe. */
void lusor_runner_free_bytes(uint8_t *ptr, size_t len);

/* Route allowlist and classification (1 = true, 0 = false; fail closed on NULL). */
int32_t lusor_runner_route_allowed(const char *verb, const char *path);
int32_t lusor_runner_route_preserves_focus(const char *verb, const char *path);
int32_t lusor_runner_route_is_input_free(const char *verb, const char *path);
int32_t lusor_runner_route_is_acting(const char *verb, const char *path);

/* Returns {"error":"denied_by_policy: ..."}. Free with lusor_runner_free_string(). */
char *lusor_runner_route_denied_json(const char *verb, const char *path);

/*
 * Validate and apply a POST /driver/settings JSON payload all-or-nothing.
 * Returns 200 on success, 400 on validation error, or 500 on internal error.
 * When response_json_out is non-NULL, writes a heap JSON string (free with
 * lusor_runner_free_string()).
 */
int32_t lusor_runner_settings_apply(const char *request_json,
                                    char **response_json_out);

/* Returns {"version":...,"values":{...}}. Free with lusor_runner_free_string(). */
char *lusor_runner_settings_active_json(void);

/* Reads one active numeric setting into value_out. Returns 1 if found, 0 otherwise. */
int32_t lusor_runner_settings_get(const char *key, double *value_out);

/* Returns the generation counter bumped when pushed settings values change. */
uint64_t lusor_runner_settings_generation(void);

/* Resets the in-memory settings store to defaults. */
void lusor_runner_settings_reset(void);

/* Process-lifetime typed-secret registry (/inputs/secret). */
int32_t lusor_runner_secret_record(const char *uid, const char *value);
int32_t lusor_runner_secret_has_targets(void);
char *lusor_runner_secret_mask(const char *raw);

/*
 * Length-aware, embedded-NUL-safe UTF-8 secret masker. Matches canonically
 * equivalent Unicode forms (NFC/NFD) while preserving unrelated bytes verbatim.
 * Writes the output byte count to *out_len and returns a non-NULL buffer on
 * success (even when *out_len == 0); free with lusor_runner_free_bytes(ptr, out_len).
 * Returns NULL (setting *out_len = 0 when non-NULL) if out_len is NULL, bytes is
 * NULL with len > 0, or the input is not valid UTF-8.
 */
uint8_t *lusor_runner_secret_mask_utf8(const uint8_t *bytes,
                                       size_t len,
                                       size_t *out_len);

/*
 * Compress a SnapshotNode JSON tree into a CompressedTreeResult JSON string.
 * Returns NULL on invalid input. Free with lusor_runner_free_string().
 */
char *lusor_runner_compress_tree_json(const char *snapshot_json, bool full_tree);

/*
 * Assemble a /state wire payload from a StatePayloadInput JSON string.
 * Returns NULL on invalid input. Free with lusor_runner_free_string().
 */
char *lusor_runner_build_state_json(const char *input_json);

/*
 * Build a degraded /state payload when no active application is available.
 * Free with lusor_runner_free_string().
 */
char *lusor_runner_build_degraded_state_json(const char *app_name,
                                             const char *package_name,
                                             double screen_width,
                                             double screen_height);

/*
 * Format a JSON array of lusor-format StructuredNode values using optional
 * FormatOptions JSON (may be NULL). Returns a FormatResult JSON string or NULL.
 * Free with lusor_runner_free_string().
 */
char *lusor_runner_format_elements_json(const char *nodes_json,
                                        const char *options_json);

/* Raw JSON response builders without a W3C envelope. Free with lusor_runner_free_string(). */
char *lusor_runner_payload_ok_json(const char *message);
char *lusor_runner_payload_error_json(const char *message);

#ifdef __cplusplus
}
#endif

#endif /* LUSOR_IOS_RUNNER_H */
