//
//  LusorDenylistFFI.m
//  Lusor Driver (agent layer for the WebDriverAgent runner — see README fork notice)
//

#import "LusorDenylistFFI.h"

#import "lusor_ios_runner.h"

NSErrorDomain const LusorDenylistErrorDomain = @"ai.lusor.driver.Denylist";

@implementation LusorDenylistFFI

+ (NSString *)libraryVersion
{
  return [NSString stringWithUTF8String:lusor_ios_version()];
}

+ (BOOL)isVerbAllowed:(NSString *)verb
{
  if (0 == verb.length) {
    return NO;
  }
  return lusor_ios_validate_verb(verb.UTF8String) == 1;
}

+ (BOOL)validateVerb:(NSString *)verb error:(NSError **)error
{
  if ([self isVerbAllowed:verb]) {
    return YES;
  }
  if (nil != error) {
    *error = [self rejectionWithSubject:[NSString stringWithFormat:@"verb '%@'", verb]
                                 reason:@"not in the iOS verb set (tap/swipe/type/launch/state/screenshot/key/back)"
                                   code:LUSOR_IOS_DENIED];
  }
  return NO;
}

+ (BOOL)validateField:(NSString *)value name:(NSString *)name error:(NSError **)error
{
  char *reason = NULL;
  int result = lusor_ios_validate_field(value.UTF8String, &reason);
  return [self throwIfDenied:result
                     subject:[NSString stringWithFormat:@"field '%@'", name]
                      reason:reason
                       error:error];
}

+ (BOOL)validateText:(NSString *)text error:(NSError **)error
{
  // UTF8String ends at an embedded U+0000, so the Rust check would see only
  // the prefix while XCTest typed the whole string: refuse NUL here.
  unichar nul = 0;
  if ([text rangeOfString:[NSString stringWithCharacters:&nul length:1]].location != NSNotFound) {
    if (nil != error) {
      *error = [self rejectionWithSubject:@"text payload"
                                   reason:@"control character U+0000 is not allowed in typed text"
                                     code:LUSOR_IOS_DENIED];
    }
    return NO;
  }
  char *reason = NULL;
  int result = lusor_ios_validate_text(text.UTF8String, &reason);
  return [self throwIfDenied:result
                     subject:@"text payload"
                      reason:reason
                       error:error];
}

#pragma mark - Private

+ (BOOL)throwIfDenied:(int)result
              subject:(NSString *)subject
               reason:(char *)reason
                error:(NSError **)error
{
  if (LUSOR_IOS_OK == result) {
    return YES;
  }
  NSString *message = @"invalid input";
  if (NULL != reason) {
    message = [NSString stringWithUTF8String:reason];
    lusor_ios_free_string(reason);
  }
  // LUSOR_IOS_DENIED and LUSOR_IOS_INVALID_INPUT both fail closed.
  if (nil != error) {
    *error = [self rejectionWithSubject:subject reason:message code:result];
  }
  return NO;
}

+ (NSError *)rejectionWithSubject:(NSString *)subject reason:(NSString *)reason code:(int)code
{
  NSString *description = [NSString stringWithFormat:@"denylist rejected %@: %@", subject, reason];
  return [NSError errorWithDomain:LusorDenylistErrorDomain
                             code:code
                         userInfo:@{NSLocalizedDescriptionKey: description}];
}

@end
