//
//  LusorDenylistFFI.h
//  Lusor Driver (agent layer for the WebDriverAgent runner — see README fork notice)
//
//  Objective-C binding over the shared-adb-lib denylist (Rust core, C ABI).
//  Linked as liblusor_ios_runner.a; declarations arrive via lusor_ios_runner.h
//  (crates/lusor-ios-runner/include). Ported from the ios-portal Swift
//  binding (DenylistFFI.swift) — semantics unchanged.
//

#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// Domain for denylist rejections. code == LUSOR_IOS_DENIED (1) for policy
/// denials, LUSOR_IOS_INVALID_INPUT (-1) for null/non-UTF-8 input (fail
/// closed; treated identically by callers).
extern NSErrorDomain const LusorDenylistErrorDomain;

/// Thin, error-returning wrapper around the C FFI in `lusor_ios_runner.h`.
///
/// The iOS gate is positively-defined: only the verb set
/// tap/swipe/type/launch/state/screenshot/key/back may reach XCUITest, and
/// every string field of a verb payload is screened before dispatch.
/// The Rust verb list is frozen (shared with the ios-portal runner), so verbs
/// outside it (e.g. kill) are carried by the endpoint allowlist in
/// LusorDenylistGate instead of the FFI verb check, or pass it as the verb
/// they are a form of: longPress as tap, drag as swipe, and set_value
/// (a picker-wheel value) as type, its value screened with
/// validateText like typed text.
@interface LusorDenylistFFI : NSObject

/// Version of the linked Rust library — logged once at server start so
/// device logs prove which denylist build is in force.
+ (NSString *)libraryVersion;

/// YES when `verb` is in the positively-defined iOS verb set.
+ (BOOL)isVerbAllowed:(NSString *)verb;

/// Returns NO with a LusorDenylistErrorDomain error unless `verb` is in
/// the iOS verb set.
+ (BOOL)validateVerb:(NSString *)verb error:(NSError **)error;

/// Validate a command-shaped field (bundle identifier, rect string)
/// against the full denylist: blocked commands, blocked prefixes, and
/// shell metacharacters.
+ (BOOL)validateField:(NSString *)value name:(NSString *)name error:(NSError **)error;

/// Validate free text typed into the UI (`type` text, a `set_value` value)
/// for transport only: size, NUL and C0 control characters other than tab,
/// newline and carriage return. XCTest types it; no shell runs it, so shell
/// syntax (`$()`, backticks, `<`, `>`, newlines) is ordinary text.
+ (BOOL)validateText:(NSString *)text error:(NSError **)error;

@end

NS_ASSUME_NONNULL_END
