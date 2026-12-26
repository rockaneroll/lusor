//
//  LusorDenylistGate.m
//  Lusor Driver (agent layer for the WebDriverAgent runner — see README fork notice)
//

#import "LusorDenylistGate.h"

#import <objc/runtime.h>
#import <objc/message.h>
#include <string.h>

#import "FBLogger.h"
#import "FBRoute.h"
#import "FBRouteRequest.h"
#import "LusorAgentCommands.h"
#import "RouteResponse.h"
#import "lusor_ios_runner.h"

/// Declaration anchor for the swizzled selector (the implementation is the
/// C function below, installed onto the private FBRoute subclasses at +load).
@interface FBRoute (LusorDenylistGateSwizzle)
- (void)lusor_mountRequest:(FBRouteRequest *)request intoResponse:(RouteResponse *)response;
@end

static BOOL LusorGateInstalled = NO;

@implementation LusorDenylistGate

+ (BOOL)isInstalled
{
  return LusorGateInstalled;
}

+ (BOOL)allowsRequestWithVerb:(NSString *)verb path:(NSString *)path
{
  if (0 == verb.length || 0 == path.length) {
    return NO;
  }
  return lusor_runner_route_allowed(verb.UTF8String, path.UTF8String) == 1;
}

#pragma mark - Swizzle installation

/// Swizzled -[FBRoute mountRequest:intoResponse:] body: gate first, call the
/// original implementation (which lands on the lusor_ selector after the
/// exchange) only when the route is allowlisted; otherwise answer 403.
static void LusorGatedMountRequest(id self, SEL _cmd, FBRouteRequest *request, RouteResponse *response)
{
  (void)_cmd;
  NSString *verb = nil;
  NSString *path = nil;
  @try {
    verb = [self valueForKey:@"verb"];
    path = [self valueForKey:@"path"];
  } @catch (NSException *exception) {
    [FBLogger logFmt:@"LusorDenylistGate: failed to introspect route, denying: %@", exception.reason];
  }

  if ([LusorDenylistGate allowsRequestWithVerb:verb path:path]) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wcast-function-type-strict"
    void (*originalMsgSend)(id, SEL, FBRouteRequest *, RouteResponse *) =
      ((void (*)(id, SEL, FBRouteRequest *, RouteResponse *))objc_msgSend);
#pragma clang diagnostic pop
    const char *verbUTF8 = verb.UTF8String;
    const char *pathUTF8 = path.UTF8String;
    if (lusor_runner_route_is_acting(verbUTF8, pathUTF8) == 1) {
      id<FBResponsePayload> refusal = [LusorAgentCommands unrestoredAXTimeoutRefusal];
      if (nil != refusal) {
        [refusal dispatchWithResponse:response];
        return;
      }
    }
    // Before and after, because a route can re-enter while another
    // spins the run loop, so a focus check may run in the middle of this one.
    BOOL changesUI = (lusor_runner_route_preserves_focus(verbUTF8, pathUTF8) == 0);
    BOOL sendsInput = (lusor_runner_route_is_input_free(verbUTF8, pathUTF8) == 0);
    if (changesUI) {
      [LusorAgentCommands invalidateKeyboardFocusProof];
    }
    if (sendsInput) {
      [LusorAgentCommands noteInput];
    }
    @try {
      originalMsgSend(self, @selector(lusor_mountRequest:intoResponse:), request, response);
    } @finally {
      if (changesUI) {
        [LusorAgentCommands invalidateKeyboardFocusProof];
      }
      if (sendsInput) {
        [LusorAgentCommands noteInput];
      }
    }
    return;
  }

  NSString *resolvedPath = path ?: request.URL.path;
  char *deniedJSON = lusor_runner_route_denied_json(verb.UTF8String, resolvedPath.UTF8String);
  NSData *body = nil;
  if (NULL != deniedJSON) {
    body = [NSData dataWithBytes:deniedJSON length:strlen(deniedJSON)];
    lusor_runner_free_string(deniedJSON);
  } else {
    NSString *fallbackMessage = [NSString stringWithFormat:@"denied_by_policy: %@ %@ is outside the Lusor endpoint allowlist",
                                 verb ?: @"?", resolvedPath ?: @"?"];
    body = [NSJSONSerialization dataWithJSONObject:@{@"error": fallbackMessage}
                                           options:(NSJSONWritingOptions)0
                                             error:nil];
  }
  [FBLogger logFmt:@"LusorDenylistGate: 403 %@ %@", verb ?: @"?", resolvedPath ?: @"?"];
  response.statusCode = 403;
  [response setHeader:@"Content-Type" value:@"application/json"];
  [response respondWithData:body];
}

+ (void)load
{
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    // Both private FBRoute subclasses route every command execution through
    // mountRequest:intoResponse: — swizzling both covers the entire surface.
    NSArray<NSString *> *classNames = @[@"FBRoute_TargetAction", @"FBRoute_Sync"];
    NSUInteger installed = 0;
    for (NSString *className in classNames) {
      Class routeClass = objc_getClass(className.UTF8String);
      if (Nil == routeClass) {
        [FBLogger logFmt:@"LusorDenylistGate: WARNING: %@ not found — endpoint gate INCOMPLETE", className];
        continue;
      }
      SEL originalSelector = @selector(mountRequest:intoResponse:);
      SEL swizzledSelector = @selector(lusor_mountRequest:intoResponse:);
      Method originalMethod = class_getInstanceMethod(routeClass, originalSelector);
      if (NULL == originalMethod) {
        [FBLogger logFmt:@"LusorDenylistGate: WARNING: %@ has no mountRequest:intoResponse: — endpoint gate INCOMPLETE", className];
        continue;
      }
      BOOL added = class_addMethod(routeClass,
                                   swizzledSelector,
                                   (IMP)LusorGatedMountRequest,
                                   method_getTypeEncoding(originalMethod));
      if (!added) {
        [FBLogger logFmt:@"LusorDenylistGate: WARNING: could not add swizzled method on %@ — endpoint gate INCOMPLETE", className];
        continue;
      }
      Method swizzledMethod = class_getInstanceMethod(routeClass, swizzledSelector);
      method_exchangeImplementations(originalMethod, swizzledMethod);
      installed += 1;
    }
    LusorGateInstalled = (installed == classNames.count);
    [FBLogger log:@"LusorDenylistGate: endpoint allowlist installed"];
  });
}

@end
