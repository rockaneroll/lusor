//
//  LusorResponsePayload.m
//  Lusor Driver (agent layer for the WebDriverAgent runner — see README fork notice)
//

#import "LusorResponsePayload.h"

#include <string.h>

#import "FBLogger.h"
#import "RouteResponse.h"
#import "lusor_ios_runner.h"

@interface LusorJSONPayload ()
@property (nonatomic, strong, nullable) id object;
@property (nonatomic, copy, nullable) NSData *rawBody;
@property (nonatomic, assign) NSInteger statusCode;
@end

@implementation LusorJSONPayload

+ (instancetype)payloadWithObject:(id)object statusCode:(NSInteger)statusCode
{
  LusorJSONPayload *payload = [self new];
  payload.object = object;
  payload.statusCode = statusCode;
  return payload;
}

+ (instancetype)payloadWithJSONData:(NSData *)jsonData statusCode:(NSInteger)statusCode
{
  LusorJSONPayload *payload = [self new];
  payload.rawBody = jsonData;
  payload.statusCode = statusCode;
  return payload;
}

+ (instancetype)okWithMessage:(NSString *)message
{
  char *json = lusor_runner_payload_ok_json((message ?: @"").UTF8String);
  if (NULL != json) {
    NSData *data = [NSData dataWithBytes:json length:strlen(json)];
    lusor_runner_free_string(json);
    return [self payloadWithJSONData:data statusCode:200];
  }
  return [self payloadWithObject:@{@"message": message ?: @""} statusCode:200];
}

+ (instancetype)errorWithMessage:(NSString *)message statusCode:(NSInteger)statusCode
{
  char *json = lusor_runner_payload_error_json((message ?: @"").UTF8String);
  if (NULL != json) {
    NSData *data = [NSData dataWithBytes:json length:strlen(json)];
    lusor_runner_free_string(json);
    return [self payloadWithJSONData:data statusCode:statusCode];
  }
  return [self payloadWithObject:@{@"error": message ?: @""} statusCode:statusCode];
}

- (void)dispatchWithResponse:(RouteResponse *)response
{
  NSData *body = self.rawBody;
  if (nil == body) {
    id object = self.object;
    NSError *error = nil;
    if (nil != object) {
      body = [NSJSONSerialization dataWithJSONObject:object
                                             options:(NSJSONWritingOptions)0
                                               error:&error];
    }
    if (nil == body) {
      [FBLogger logFmt:@"Failed to serialize Lusor JSON payload: %@", error];
      response.statusCode = 500;
      [response setHeader:@"Content-Type" value:@"application/json"];
      [response respondWithData:[NSJSONSerialization dataWithJSONObject:@{@"error": @"internal_error: response serialization failed"}
                                                                options:(NSJSONWritingOptions)0
                                                                  error:nil]];
      return;
    }
  }
  response.statusCode = self.statusCode;
  [response setHeader:@"Content-Type" value:@"application/json"];
  if (self.serverTiming.length > 0) {
    [response setHeader:@"Server-Timing" value:self.serverTiming];
  }
  [response respondWithData:body];
}

@end

@interface LusorRawDataPayload ()
@property (nonatomic, copy) NSData *data;
@property (nonatomic, copy) NSString *contentType;
@end

@implementation LusorRawDataPayload

+ (instancetype)payloadWithData:(NSData *)data contentType:(NSString *)contentType
{
  LusorRawDataPayload *payload = [self new];
  payload.data = data;
  payload.contentType = contentType;
  return payload;
}

- (void)dispatchWithResponse:(RouteResponse *)response
{
  response.statusCode = 200;
  [response setHeader:@"Content-Type" value:self.contentType];
  [response respondWithData:self.data];
}

@end
