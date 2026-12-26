//
//  LusorSettings.h
//  Lusor Driver (agent layer for the WebDriverAgent runner — see README fork notice)
//
//  The driver's tuning values in one table, each with a default and
//  an allowed range, set at runtime without a reinstall:
//
//    POST /driver/settings  {version, values: {key: value}} → {version, values}
//
//  Every value is a number, except `exclusion_candidates`: the ordered list of
//  attribute exclusions a slow screen tries, each a list of names from a fixed
//  set of attributes no Lusor code reads.
//
//  A push replaces every earlier one: a key it leaves out is back at its
//  default. It is all or nothing: an unknown key, a value that is not a
//  number, or one outside its range answers 400 and changes nothing. The
//  values live in memory only, so a runner restart starts on the defaults
//  until the bridge pushes again. `GET /status` reports the active values
//  and the pushed version (0 = defaults) under `value.lusor_settings`.
//
//  Writes are on the main queue, where FBWebServer runs every route but
//  `GET /status`, which reads them under the same lock from its connection queue.
//

#import <Foundation/Foundation.h>

#import "FBCommandHandler.h"

NS_ASSUME_NONNULL_BEGIN

extern NSString *const LusorSettingSlowReadMs;
extern NSString *const LusorSettingExclusionGain;
extern NSString *const LusorSettingExclusionCandidates;
extern NSString *const LusorSettingReadBudgetMs;
extern NSString *const LusorSettingReadBudgetMarginMs;
extern NSString *const LusorSettingDetectionReadMaxMs;
extern NSString *const LusorSettingSlowCellsBudgetMs;
extern NSString *const LusorSettingListDragPressMs;
extern NSString *const LusorSettingScrollToDragVelocity;
extern NSString *const LusorSettingScrollToDragHoldMs;
extern NSString *const LusorSettingScrollToDragShare;
extern NSString *const LusorSettingScrollToAXTimeoutMs;
extern NSString *const LusorSettingScrollToBudgetMs;
extern NSString *const LusorSettingIdleTimeoutDefaultMs;
extern NSString *const LusorSettingSettleMaxMs;
extern NSString *const LusorSettingBackSwipeMs;
extern NSString *const LusorSettingTreeReadAXTimeoutMs;

/// The active value of `key`, in the unit its name gives.
double LusorSettingValue(NSString *key);

/// The exclusions a slow screen tries, in order, each a list of
/// attribute names (XC_kAXXCAttribute<name>); empty turns detection off.
NSArray<NSArray<NSString *> *> *LusorSettingExclusionCandidateNames(void);

/// Changes whenever a push changes the active values, so state derived from
/// them (the slow-screen exclusions) can be dropped.
NSUInteger LusorSettingsGeneration(void);

@interface LusorSettings : NSObject <FBCommandHandler>

/// {version, values}: what `/status` and the settings route report.
+ (NSDictionary *)activeSettings;

/// Resets active runtime settings back to defaults.
+ (void)reset;

@end

NS_ASSUME_NONNULL_END
