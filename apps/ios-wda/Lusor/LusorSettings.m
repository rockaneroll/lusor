//
//  LusorSettings.m
//  Lusor Driver (agent layer for the WebDriverAgent runner — see README fork notice)
//

#import "LusorSettings.h"

#include <string.h>

#import "FBLogger.h"
#import "FBRoute.h"
#import "FBRouteRequest.h"
#import "LusorResponsePayload.h"
#import "lusor_ios_runner.h"

NSString *const LusorSettingSlowReadMs = @"slow_read_ms";
NSString *const LusorSettingExclusionGain = @"exclusion_gain";
NSString *const LusorSettingExclusionCandidates = @"exclusion_candidates";
NSString *const LusorSettingReadBudgetMs = @"read_budget_ms";
NSString *const LusorSettingReadBudgetMarginMs = @"read_budget_margin_ms";
NSString *const LusorSettingDetectionReadMaxMs = @"detection_read_max_ms";
NSString *const LusorSettingSlowCellsBudgetMs = @"slow_cells_budget_ms";
NSString *const LusorSettingListDragPressMs = @"list_drag_press_ms";
NSString *const LusorSettingScrollToDragVelocity = @"scroll_to_drag_velocity";
NSString *const LusorSettingScrollToDragHoldMs = @"scroll_to_drag_hold_ms";
NSString *const LusorSettingScrollToDragShare = @"scroll_to_drag_share";
NSString *const LusorSettingScrollToAXTimeoutMs = @"scroll_to_ax_timeout_ms";
NSString *const LusorSettingScrollToBudgetMs = @"scroll_to_budget_ms";
NSString *const LusorSettingIdleTimeoutDefaultMs = @"idle_timeout_default_ms";
NSString *const LusorSettingSettleMaxMs = @"settle_max_ms";
NSString *const LusorSettingBackSwipeMs = @"back_swipe_ms";
NSString *const LusorSettingTreeReadAXTimeoutMs = @"tree_read_ax_timeout_ms";

double LusorSettingValue(NSString *key)
{
  double value = 0.0;
  int32_t found = lusor_runner_settings_get(key.UTF8String, &value);
  NSCAssert(1 == found, @"unknown Lusor setting %@", key);
  return value;
}

NSArray<NSArray<NSString *> *> *LusorSettingExclusionCandidateNames(void)
{
  NSDictionary *active = [LusorSettings activeSettings];
  id values = active[@"values"];
  id candidates = [values isKindOfClass:NSDictionary.class]
    ? ((NSDictionary *)values)[LusorSettingExclusionCandidates]
    : nil;
  return [candidates isKindOfClass:NSArray.class] ? (NSArray<NSArray<NSString *> *> *)candidates : @[];
}

NSUInteger LusorSettingsGeneration(void)
{
  return (NSUInteger)lusor_runner_settings_generation();
}

@implementation LusorSettings

+ (NSArray *)routes
{
  return @[
    [[FBRoute POST:@"/driver/settings"].withoutSession respondWithTarget:self action:@selector(handleSetSettings:)],
  ];
}

+ (NSDictionary *)activeSettings
{
  char *json = lusor_runner_settings_active_json();
  if (NULL == json) {
    return @{@"version": @0, @"values": @{}};
  }
  NSData *data = [NSData dataWithBytes:json length:strlen(json)];
  lusor_runner_free_string(json);
  id parsed = [NSJSONSerialization JSONObjectWithData:data options:(NSJSONReadingOptions)0 error:nil];
  return [parsed isKindOfClass:NSDictionary.class] ? (NSDictionary *)parsed : @{@"version": @0, @"values": @{}};
}

+ (void)reset
{
  lusor_runner_settings_reset();
}

+ (id<FBResponsePayload>)handleSetSettings:(FBRouteRequest *)request
{
  NSDictionary *body = request.arguments;
  NSString *requestJSON = nil;
  if ([body isKindOfClass:NSDictionary.class] && [NSJSONSerialization isValidJSONObject:body]) {
    NSData *encoded = [NSJSONSerialization dataWithJSONObject:body options:(NSJSONWritingOptions)0 error:nil];
    if (nil != encoded) {
      requestJSON = [[NSString alloc] initWithData:encoded encoding:NSUTF8StringEncoding];
    }
  }
  if (nil == requestJSON) {
    return [LusorJSONPayload errorWithMessage:@"invalid_param: body must be a JSON object" statusCode:400];
  }

  char *responseJSON = NULL;
  int32_t statusCode = lusor_runner_settings_apply(requestJSON.UTF8String, &responseJSON);
  NSData *responseData = nil;
  if (NULL != responseJSON) {
    responseData = [NSData dataWithBytes:responseJSON length:strlen(responseJSON)];
    lusor_runner_free_string(responseJSON);
  }
  if (200 == statusCode) {
    [FBLogger logFmt:@"Lusor: settings applied (generation %llu)",
     (unsigned long long)lusor_runner_settings_generation()];
  }
  if (nil != responseData) {
    return [LusorJSONPayload payloadWithJSONData:responseData statusCode:(NSInteger)statusCode];
  }
  return [LusorJSONPayload errorWithMessage:@"internal_error: response serialization failed" statusCode:500];
}

@end
