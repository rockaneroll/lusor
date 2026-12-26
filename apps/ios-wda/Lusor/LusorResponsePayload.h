//
//  LusorResponsePayload.h
//  Lusor Driver (agent layer for the WebDriverAgent runner — see README fork notice)
//
//  Raw response payloads for the agent endpoints. Unlike WDA's W3C envelope
//  ({"value": …, "sessionId": …}), the Lusor contract — inherited from the
//  ios-portal runner and pinned by the adapter / Mac bridge — is
//  raw JSON bodies and raw image bytes:
//    /state, /vision/a11y        → application/json, payload at top level
//    gesture/input acks + errors → application/json {"message":…}/{"error":…}
//    /vision/screenshot          → image/png raw bytes
//  Status codes are the ios-portal ones: 200 ok, 400 bad request / tool
//  failure, 403 denylist rejection.
//

#import <Foundation/Foundation.h>

#import "FBResponsePayload.h"

NS_ASSUME_NONNULL_BEGIN

/// Serializes an arbitrary JSON object as the raw response body with an
/// explicit HTTP status code (no W3C envelope).
@interface LusorJSONPayload : NSObject <FBResponsePayload>

+ (instancetype)payloadWithObject:(id)object statusCode:(NSInteger)statusCode;

/// Wraps pre-serialized JSON UTF-8 bytes with an explicit HTTP status code.
+ (instancetype)payloadWithJSONData:(NSData *)jsonData statusCode:(NSInteger)statusCode;

/// Convenience: 200 {"message": message}.
+ (instancetype)okWithMessage:(NSString *)message;

/// Convenience: statusCode {"error": message}.
+ (instancetype)errorWithMessage:(NSString *)message statusCode:(NSInteger)statusCode;

/// When set, sent verbatim as the `Server-Timing` response header
/// (per-stage handler time, instrumentation only).
@property (nonatomic, copy, nullable) NSString *serverTiming;

@end

/// Writes raw bytes with an explicit Content-Type (screenshots).
@interface LusorRawDataPayload : NSObject <FBResponsePayload>

+ (instancetype)payloadWithData:(NSData *)data contentType:(NSString *)contentType;

@end

NS_ASSUME_NONNULL_END
