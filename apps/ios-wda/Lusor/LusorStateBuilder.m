//
//  LusorStateBuilder.m
//  Lusor Driver (agent layer for the WebDriverAgent runner — see README fork notice)
//
//  Snapshot-walk context collection derived from droidrun's WebDriverAgent
//  fork (fb_mobilerunA11yStateWithScale / fb_a11yNodeForSnapshot in
//  XCUIApplication+FBHelpers, Copyright (c) 2026-present, Droidrun,
//  BSD-style license); degraded-payload behavior ported from the
//  ios-portal runner (DroidrunPortalTools.fetchStateFull).
//

#import "LusorStateBuilder.h"

#import <UIKit/UIKit.h>
#import <XCTest/XCTest.h>
#include <string.h>

#import "FBElementHelpers.h"
#import "FBElementTypeTransformer.h"
#import "FBLogger.h"
#import "FBXCAccessibilityElement.h"
#import "FBXCAXClientProxy.h"
#import "FBXCElementSnapshotWrapper.h"
#import "LusorAgentCommands.h"
#import "LusorCompressedTree.h"
#import "XCUIApplication.h"
#import "XCUIApplication+FBHelpers.h"
#import "XCUIDevice.h"
#import "XCUIElement+FBUID.h"
#import "XCUIElement+FBUtilities.h"
#import "XCUIElement+FBWebDriverAttributes.h"
#import "XCTestPrivateSymbols.h"
#import "lusor_ios_runner.h"

/// Keep this shorter than clients' /state HTTP timeout (ios-portal parity).
static const NSTimeInterval LusorStateWindowTimeout = 2.0;
/// XCTest's standard snapshot cuts an element's `value` at 512
/// bytes (XCUIElement+FBUtilities.h). A UTF-8 value this long may have been
/// cut (up to one 4-byte character short of the limit).
static const NSUInteger LusorSnapshotValueCutBytes = 508;
/// How long the foreground app gets to answer one accessibility
/// request before it is reported as not responding. A responsive app answers
/// one attribute in milliseconds even when its whole tree takes seconds.
static const NSTimeInterval LusorResponsiveTimeout = 2.0;
/// kAXErrorIPCTimeout: the AX request to the app timed out. The AXError
/// header is not in the iOS SDK, so the value is spelled out.
static const NSInteger LusorAXErrorIPCTimeout = -25216;
/// The accessibility attribute UIKit answers with a scroll view's
/// visible content span, (visibleBounds.minY, visibleBounds.maxY) over its
/// content height, from the element's nearest scroll view (itself included).
static NSString *const LusorVisibleVerticalScrollAreaAttribute = @"XC_kAXXCAttributeVisibleVerticalScrollArea";
/// The most containers one /state reads.
static const NSUInteger LusorScrollAreaMax = 6;
/// No scroll read starts after this, plus the still gap, from the
/// first one.
static const NSTimeInterval LusorScrollBudget = 0.1;
/// A container's second read comes at least this long after its
/// first, more than one display frame at 60 Hz, so a scroll still moving
/// changes its span between them.
static const NSTimeInterval LusorScrollStillGap = 0.025;
/// One scroll read's accessibility timeout, so a read that does
/// not answer ends at this, and the batch with it. Worst case added to
/// /state: budget + still gap + one timed-out read, about 0.33 s.
static const NSTimeInterval LusorScrollReadTimeout = 0.2;
/// Content (points) past a visible edge up to this is no content.
static const double LusorScrollEdgeTolerance = 2.0;

static NSNumber *LusorElapsedMs(NSTimeInterval from, NSTimeInterval to)
{
  return @(lround((to - from) * 1000.0));
}

/// The accessibility client's current request timeout, or nil when it cannot
/// be read (it is then left unchanged, since it could not be restored).
static NSNumber *_Nullable LusorCurrentAXTimeout(void)
{
  id client = [XCUIDevice.sharedDevice accessibilityInterface];
  if (![client respondsToSelector:NSSelectorFromString(@"AXTimeout")]) {
    return nil;
  }
  id value = [client valueForKey:@"AXTimeout"];
  return [value isKindOfClass:NSNumber.class] && [value doubleValue] > 0 ? value : nil;
}

@implementation LusorStateBuilder

+ (nullable NSDictionary *)buildStatePayloadWithFullTree:(BOOL)fullTree
                                                    both:(BOOL)both
                                                    path:(NSString *)path
                                                     log:(nullable LusorReadLog *)log
                                           notResponding:(XCUIApplication *_Nullable *_Nonnull)notResponding
{
  return [self buildStatePayloadWithFullTree:fullTree both:both path:path log:log
                                       given:nil givenApplication:nil notResponding:notResponding];
}

+ (nullable NSDictionary *)buildStatePayloadWithFullTree:(BOOL)fullTree
                                                    both:(BOOL)both
                                                    path:(NSString *)path
                                                     log:(nullable LusorReadLog *)log
                                                snapshot:(nullable id<FBXCElementSnapshot>)snapshot
                                           ofApplication:(XCUIApplication *)app
                                           notResponding:(XCUIApplication *_Nullable *_Nonnull)notResponding
{
  return [self buildStatePayloadWithFullTree:fullTree both:both path:path log:log
                                       given:snapshot givenApplication:app notResponding:notResponding];
}

/// `given`, when it is a read of `givenApp` that is still the
/// foreground app and holds a window, replaces the responsiveness check and
/// the tree read; otherwise the payload is built exactly as without it.
+ (nullable NSDictionary *)buildStatePayloadWithFullTree:(BOOL)fullTree
                                                    both:(BOOL)both
                                                    path:(NSString *)path
                                                     log:(nullable LusorReadLog *)log
                                                   given:(nullable id<FBXCElementSnapshot>)given
                                        givenApplication:(nullable XCUIApplication *)givenApp
                                           notResponding:(XCUIApplication *_Nullable *_Nonnull)notResponding
{
  // A caller's own log reports this read in its reply; without
  // one the payload reports it.
  LusorReadLog *reads = log ?: [LusorReadLog new];
  // `both` only adds the complete tree to a default reply.
  both = both && !fullTree;
  *notResponding = nil;
  NSProcessInfo *processInfo = NSProcessInfo.processInfo;
  NSTimeInterval tStart = processInfo.systemUptime;

  XCUIApplication *app = XCUIApplication.fb_activeApplication;
  NSTimeInterval tApp = processInfo.systemUptime;
  if (nil == app) {
    return [self degradedPayloadWithAppName:@"" packageName:@""];
  }

  NSString *bundleId = app.bundleID ?: @"";
  BOOL useGiven = nil != given && nil != givenApp && app.processID > 0 && app.processID == givenApp.processID
    && [bundleId isEqualToString:givenApp.bundleID ?: @""] && [self snapshotHasWindow:given];

  // A hung app would hold this route (and every route queued
  // behind it) for XCTest's whole accessibility timeout per tree read.
  NSTimeInterval responsiveSeconds = 0;
  if (!useGiven && ![self applicationResponds:app elapsed:&responsiveSeconds]) {
    *notResponding = app;
    return nil;
  }
  NSTimeInterval tResponsive = processInfo.systemUptime;

  // The one accessibility-tree fetch of this call. The tree text
  // and the phone_state hints are both derived from it.
  // Or the caller's read of it (`given`), the fetch it came from.
  id<FBXCElementSnapshot> snapshot = useGiven ? given : [self snapshotOfApplication:app path:path log:reads];
  NSUInteger treeFetches = 1;
  NSTimeInterval tSnapshot = processInfo.systemUptime;
  if (nil == snapshot && (reads.lastReadTimedOut || reads.lastReadUnbounded)) {
    *notResponding = app;
    return nil;
  }

  // Window guard (ios-portal hardening): only when the snapshot shows no
  // window yet, e.g. an app still launching or a stale foreground app
  // reference. The retake replaces a snapshot that held no window subtree.
  BOOL waitedForWindow = NO;
  BOOL windowReady = [self snapshotHasWindow:snapshot];
  if (!windowReady) {
    waitedForWindow = YES;
    XCUIElement *window = [app.windows elementBoundByIndex:0];
    if ([window waitForExistenceWithTimeout:LusorStateWindowTimeout]) {
      snapshot = [self snapshotOfApplication:app path:path log:reads];
      treeFetches += 1;
      if (nil == snapshot && (reads.lastReadTimedOut || reads.lastReadUnbounded)) {
        *notResponding = app;
        return nil;
      }
      windowReady = [self snapshotHasWindow:snapshot];
    }
  }
  NSTimeInterval tWindow = processInfo.systemUptime;

  NSString *tree = @"";
  // The complete tree of the same snapshot (`both` only).
  NSString *wholeTree = @"";
  NSUInteger wholeEmitted = 0;
  NSUInteger nodesWalked = 0;
  NSUInteger nodesEmitted = 0;
  NSMutableDictionary *context = [NSMutableDictionary dictionary];
  CGSize screenSize = CGSizeZero;
  NSString *focusFull = @"none";
  NSTimeInterval focusFullSeconds = 0;
  NSArray<LusorScrollContainer *> *scrollContainers = @[];
  if (nil != snapshot) {
    @try {
      LusorCompressedTreeResult *walk = [LusorCompressedTree treeFromSnapshot:snapshot fullTree:fullTree];
      // A second walk of this one snapshot, serialised unfiltered.
      // Containers, focus and hints stay the first walk's (the same nodes).
      LusorCompressedTreeResult *whole = both ? [LusorCompressedTree treeFromSnapshot:snapshot fullTree:YES] : nil;
      nodesWalked = walk.nodesWalked;
      scrollContainers = windowReady ? walk.scrollContainers : @[];
      // The focused text input's value, uncut, when the snapshot
      // may have cut it; `cut` stays YES when it could not be read again.
      NSString *fullValue = nil;
      BOOL cut = NO;
      if (nil != walk.focusedSnapshot) {
        NSTimeInterval tFull = processInfo.systemUptime;
        fullValue = [self uncutValueOfFocused:walk.focusedSnapshot inApplication:app cut:&cut];
        focusFullSeconds = processInfo.systemUptime - tFull;
        focusFull = nil != fullValue ? @"read" : (cut ? @"cut" : @"none");
      }
      if (windowReady) {
        tree = walk.text;
        nodesEmitted = walk.nodesEmitted;
        if (nil != fullValue && NSNotFound != walk.focusedValueRange.location) {
          id<FBXCElementSnapshot> focused = walk.focusedSnapshot;
          NSString *uid = LusorHasSecretTargets() ? [FBXCElementSnapshotWrapper wdUIDWithSnapshot:focused] : nil;
          NSString *line = LusorTreeLineValue(uid, NO, fullValue,
                                              LusorTreeLineValue(nil, NO, focused.placeholderValue, @""));
          tree = [tree stringByReplacingCharactersInRange:walk.focusedValueRange withString:line];
        }
        if (nil != whole) {
          wholeTree = whole.text;
          wholeEmitted = whole.nodesEmitted;
          if (nil != fullValue && NSNotFound != whole.focusedValueRange.location) {
            id<FBXCElementSnapshot> focused = whole.focusedSnapshot;
            NSString *uid = LusorHasSecretTargets() ? [FBXCElementSnapshotWrapper wdUIDWithSnapshot:focused] : nil;
            NSString *line = LusorTreeLineValue(uid, NO, fullValue,
                                                LusorTreeLineValue(nil, NO, focused.placeholderValue, @""));
            wholeTree = [wholeTree stringByReplacingCharactersInRange:whole.focusedValueRange withString:line];
          }
        }
      }
      if (walk.keyboardVisible) {
        context[@"keyboardVisible"] = @YES;
      }
      if (nil != walk.focusedSnapshot) {
        [self recordFocusedSnapshot:walk.focusedSnapshot fullValue:fullValue cut:cut context:context];
      }
      FBXCElementSnapshotWrapper *wrapped = [FBXCElementSnapshotWrapper ensureWrapped:snapshot];
      screenSize = wrapped.wdFrame.size;
      id appName = LusorMaskTypedSecrets(snapshot.label);
      if ([appName isKindOfClass:NSString.class] && [(NSString *)appName length] > 0) {
        context[@"currentApp"] = appName;
      }
    } @catch (NSException *exception) {
      [FBLogger logFmt:@"Lusor /state: snapshot serialisation raised, returning empty tree: %@", exception.reason];
      tree = @"";
      nodesEmitted = 0;
      wholeTree = @"";
      wholeEmitted = 0;
    }
  }
  // An entry's indexes point into this snapshot's tree, so no
  // tree returned means no scroll read and no entry.
  if (0 == tree.length) {
    scrollContainers = @[];
  }
  if (screenSize.width <= 0 || screenSize.height <= 0) {
    screenSize = [self fallbackScreenSizeForOrientation:app.interfaceOrientation];
  }
  NSTimeInterval tSerialise = processInfo.systemUptime;

  // Each scroll container's own scroll position.
  NSString *scrollRead = @"none";
  NSUInteger scrollMoving = 0;
  BOOL scrollChecked = NO;
  BOOL scrollTruncated = NO;
  NSArray<NSDictionary *> *scrollAreas = [self scrollAreasOf:scrollContainers
                                                        read:&scrollRead
                                                      moving:&scrollMoving
                                                     checked:&scrollChecked
                                                   truncated:&scrollTruncated];
  NSTimeInterval tScroll = processInfo.systemUptime;

  NSMutableDictionary *phoneState = [NSMutableDictionary dictionary];
  phoneState[@"currentApp"] = LusorMaskTypedSecrets(context[@"currentApp"] ?: bundleId) ?: @"";
  phoneState[@"packageName"] = bundleId;
  phoneState[@"keyboardVisible"] = @([context[@"keyboardVisible"] boolValue]);
  phoneState[@"isEditable"] = @([context[@"isEditable"] boolValue]);
  phoneState[@"focusedElement"] = context[@"focusedElement"] ?: [NSNull null];

  // Per-region cost of this call. HTTP time minus total_ms is
  // the route, JSON encoding and transport overhead outside this builder.
  NSDictionary *timing = @{
    @"active_app_ms": LusorElapsedMs(tStart, tApp),
    @"responsive_ms": LusorElapsedMs(0, responsiveSeconds),
    @"snapshot_ms": LusorElapsedMs(tResponsive, tSnapshot),
    @"window_wait_ms": LusorElapsedMs(tSnapshot, tWindow),
    @"serialise_ms": LusorElapsedMs(tWindow + focusFullSeconds, tSerialise),
    @"focus_full_ms": LusorElapsedMs(0, focusFullSeconds),
    @"scroll_ms": LusorElapsedMs(tSerialise, tScroll),
    @"total_ms": LusorElapsedMs(tStart, tScroll),
  };
  NSMutableDictionary *metrics = [@{
    @"filter": fullTree ? @"full" : @"actionable",
    @"tree_fetches": @(treeFetches),
    @"window_wait": @(waitedForWindow),
    @"nodes_walked": @(nodesWalked),
    @"nodes_emitted": @(nodesEmitted),
    @"tree_bytes": @([tree lengthOfBytesUsingEncoding:NSUTF8StringEncoding]),
    @"focus_full": focusFull,
    @"scroll": scrollRead,
    @"scroll_containers": @(scrollContainers.count),
    @"scroll_areas": @(scrollAreas.count),
    @"scroll_moving": @(scrollMoving),
    @"scroll_checked": @(scrollChecked),
    @"timing": timing,
  } mutableCopy];
  // A reply carrying `a11y_tree_full` says so here; without
  // `both` the metrics are as before.
  if (both) {
    metrics[@"both"] = @YES;
    metrics[@"full_nodes_emitted"] = @(wholeEmitted);
    metrics[@"full_tree_bytes"] = @([wholeTree lengthOfBytesUsingEncoding:NSUTF8StringEncoding]);
  }
  [FBLogger logFmt:@"Lusor /state: filter=%@ fetches=%@ window_wait=%@ nodes=%lu/%lu bytes=%@ focus_full=%@ scroll=%@ %lu/%lu ms app=%@ responsive=%@ snapshot=%@ window=%@ serialise=%@ focus_full=%@ scroll=%@ total=%@",
   metrics[@"filter"], metrics[@"tree_fetches"], waitedForWindow ? @"yes" : @"no",
   (unsigned long)nodesEmitted, (unsigned long)nodesWalked, metrics[@"tree_bytes"], focusFull,
   scrollRead, (unsigned long)scrollAreas.count, (unsigned long)scrollContainers.count,
   timing[@"active_app_ms"], timing[@"responsive_ms"], timing[@"snapshot_ms"], timing[@"window_wait_ms"],
   timing[@"serialise_ms"], timing[@"focus_full_ms"], timing[@"scroll_ms"], timing[@"total_ms"]];

  NSMutableDictionary *payload = [@{
    @"a11y_tree": tree,
    @"phone_state": phoneState.copy,
    @"device_context": @{
      @"screen_bounds": @{
        @"width": @(lround(screenSize.width)),
        @"height": @(lround(screenSize.height)),
      },
    },
    @"metrics": metrics.copy,
  } mutableCopy];
  // The complete tree of the snapshot `a11y_tree` came from. The
  // scroll_areas entries are the default reply's: `tree_index` indexes this
  // tree, `shown_index` `a11y_tree`.
  if (both) {
    payload[@"a11y_tree_full"] = wholeTree;
  }
  // Absent when no container's position was read (no word).
  if (scrollAreas.count > 0) {
    payload[@"scroll_areas"] = scrollAreas;
  }
  // Some on-screen container was not read (cap or budget).
  if (scrollTruncated) {
    payload[@"scroll_areas_truncated"] = @YES;
  }
  if (nil == log) {
    payload[@"slow_read"] = reads.slowRead;
  }
  return payload.copy;
}

+ (BOOL)applicationResponds:(XCUIApplication *)app elapsed:(nullable NSTimeInterval *)elapsed
{
  NSProcessInfo *processInfo = NSProcessInfo.processInfo;
  NSTimeInterval started = processInfo.systemUptime;
  BOOL responds = [self applicationAnswersWithinTimeout:app];
  if (NULL != elapsed) {
    *elapsed = processInfo.systemUptime - started;
  }
  return responds;
}

#pragma mark - Private

/// applicationResponds: without the timing. NO only on positive evidence of
/// a hang. Log lines carry the bundle, pid, timing and the AX error
/// domain and code only: never an error description or exception reason, since
/// this runs between the parts of a secret write.
+ (BOOL)applicationAnswersWithinTimeout:(XCUIApplication *)app
{
  id<FBXCAccessibilityElement> element = app.accessibilityElement;
  if (nil == element) {
    return YES;
  }
  FBXCAXClientProxy *client = FBXCAXClientProxy.sharedClient;
  NSNumber *previous = LusorCurrentAXTimeout();
  // Without a short timeout the request would wait out XCTest's own, which
  // is the stall this check exists to avoid, and no failure could be told
  // from a slow one: the check is off, and the route runs as before.
  if (nil == previous || ![client setAXTimeout:LusorResponsiveTimeout error:NULL]) {
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
      [FBLogger log:@"Lusor: WARNING: the accessibility timeout cannot be read or set; the not-responding check is off"];
    });
    return YES;
  }
  pid_t pid = app.processID;
  NSProcessInfo *processInfo = NSProcessInfo.processInfo;
  NSTimeInterval requested = processInfo.systemUptime;
  NSDictionary *answer = nil;
  NSError *error = nil;
  NSTimeInterval waited = 0;
  @try {
    answer = [client attributesForElement:element
                               attributes:@[FB_XCAXAIsElementAttributeName]
                                    error:&error];
  } @catch (NSException *exception) {
    [FBLogger logFmt:@"Lusor: responsiveness check raised %@", exception.name];
  } @finally {
    // The request's own duration, returned or thrown, before the restore
    // call below can add to it.
    waited = processInfo.systemUptime - requested;
    LusorRestoreAXTimeout(previous);
  }
  if (nil != answer) {
    return YES;
  }
  // A hang only on positive evidence, all three of:
  // - AX itself reports an IPC timeout. XCTest wraps the AX error and carries
  //   its code under "accessibility-error"; a hung TeamChat and a stopped
  //   process both gave kAXErrorIPCTimeout (sim);
  // - the request's own duration reached the short timeout;
  // - the same process is still in the foreground afterwards (XCTest's
  //   process tracker, not the app).
  // Anything else (an app that exited or left the foreground, another AX
  // error) is left to the route's own handling.
  id axCode = error.userInfo[@"accessibility-error"];
  NSInteger axError = [axCode respondsToSelector:@selector(integerValue)] ? [axCode integerValue] : 0;
  BOOL axTimedOut = LusorAXErrorIPCTimeout == axError && waited >= LusorResponsiveTimeout * 0.9;
  BOOL stillFront = axTimedOut && app.processID == pid
    && XCUIApplicationStateRunningForeground == app.state;
  [FBLogger logFmt:@"Lusor: %@ (pid %d) gave no accessibility answer in %.1fs (timeout %@s, restored %@s, error %@ %ld, AX %ld): %@",
   app.bundleID, pid, waited, @(LusorResponsiveTimeout), previous, error.domain ?: @"none", (long)error.code,
   (long)axError,
   stillFront ? @"not responding" : (axTimedOut ? @"no longer in the foreground, not a hang" : @"not an AX timeout, not a hang")];
  return !stillFront;
}

/// The vertical scroll position of up to `LusorScrollAreaMax`
/// containers, the largest on screen first (so the cap and the budget never
/// drop the main list for a smaller one). One `scroll_areas` entry each, in
/// tree order:
/// {type, frame{x,y,width,height}, identifier (when set), tree_index,
///  shown_index (when set), visible[top,bottom], can_scroll_forward,
///  can_scroll_backward}. `tree_index` is the container's [N] in the
/// complete tree of this snapshot, whatever the filter; `shown_index` its [N]
/// in this response's `a11y_tree`, absent when that tree has no line for it.
/// `visible` is the container's visible content span (UIKit's accessibility
/// read of its bounds over its content height: below 0 or above 1 with
/// insets), forward = down.
///
/// No entry is no word, never false. A container has none when its read
/// failed or gave an implausible span; when its span may be borrowed from
/// the scroll view above it (see span:ofContainer:mayBeBorrowedGivenStill:);
/// or when it is
/// still moving (decelerating, bouncing, dragged). Only a first read that
/// claims one edge (its top or its end, not both) is read again, at least
/// `LusorScrollStillGap` later, and has no entry if its span changed. Any
/// other span stands as read: "can scroll both ways" only vetoes an end, and
/// "neither way" is content that fits, which motion does not change.
///
/// The reads run under a short accessibility timeout, set for them only and
/// restored on every path; none starts after the deadline, and a read that
/// runs into the timeout ends the batch. `*read`: none (no containers), read,
/// budget (stopped early), off (the timeout could not be read or set, so
/// nothing is read). `*checked`: the second read (and its gap) ran.
/// `*truncated`: some container was not read (the cap or the budget).
+ (NSArray<NSDictionary *> *)scrollAreasOf:(NSArray<LusorScrollContainer *> *)all
                                      read:(NSString *_Nonnull *_Nonnull)read
                                    moving:(NSUInteger *)moving
                                   checked:(BOOL *)checked
                                 truncated:(BOOL *)truncated
{
  *read = @"none";
  *moving = 0;
  *checked = NO;
  *truncated = NO;
  if (0 == all.count) {
    return @[];
  }
  // Largest first; equal areas keep tree order (a stable sort).
  NSArray<LusorScrollContainer *> *bySize = [all sortedArrayWithOptions:NSSortStable
                                                         usingComparator:^NSComparisonResult(LusorScrollContainer *a, LusorScrollContainer *b) {
    if (a.onScreenArea > b.onScreenArea) {
      return NSOrderedAscending;
    }
    return a.onScreenArea < b.onScreenArea ? NSOrderedDescending : NSOrderedSame;
  }];
  NSArray<LusorScrollContainer *> *chosen = bySize.count > LusorScrollAreaMax
    ? [bySize subarrayWithRange:NSMakeRange(0, LusorScrollAreaMax)] : bySize;
  *truncated = all.count > chosen.count;

  FBXCAXClientProxy *client = FBXCAXClientProxy.sharedClient;
  NSNumber *previous = LusorCurrentAXTimeout();
  if (nil == previous || ![client setAXTimeout:LusorScrollReadTimeout error:NULL]) {
    *read = @"off";
    *truncated = YES;
    return @[];
  }
  *read = @"read";
  NSProcessInfo *processInfo = NSProcessInfo.processInfo;
  NSTimeInterval deadline = processInfo.systemUptime + LusorScrollBudget + LusorScrollStillGap;
  NSMutableArray *first = [NSMutableArray array];
  // tree_index → the span that stands.
  NSMutableDictionary<NSNumber *, NSValue *> *still = [NSMutableDictionary dictionary];
  @try {
    // Pass 1: each chosen container's span. Only a claim of one edge (its
    // top or its end) waits for the second read (NSNull: no plausible span,
    // or no second read needed); any other span stands as read.
    BOOL stopped = NO;
    BOOL anyEdge = NO;
    for (LusorScrollContainer *container in chosen) {
      NSValue *span = nil;
      if (![self readSpanOf:container.snapshot client:client deadline:deadline span:&span]) {
        stopped = YES;
        break;
      }
      BOOL edge = nil != span && [self span:span.CGPointValue claimsOneEdgeIn:container.snapshot.frame];
      if (nil != span && !edge) {
        still[@(container.treeIndex)] = span;
      }
      anyEdge = anyEdge || edge;
      [first addObject:edge ? span : (id)NSNull.null];
    }
    if (!stopped && anyEdge) {
      [NSThread sleepForTimeInterval:LusorScrollStillGap];
      *checked = YES;
    }
    // Pass 2: the edge claims again, at least the still gap later; only an
    // unchanged span stands.
    for (NSUInteger i = 0; !stopped && i < first.count; i++) {
      if (first[i] == NSNull.null) {
        continue;
      }
      LusorScrollContainer *container = chosen[i];
      NSValue *span = nil;
      if (![self readSpanOf:container.snapshot client:client deadline:deadline span:&span]) {
        stopped = YES;
        break;
      }
      if (nil == span) {
        continue;
      }
      if (![span isEqualToValue:first[i]]) {
        *moving += 1;
        continue;
      }
      still[@(container.treeIndex)] = span;
    }
    if (stopped) {
      *read = @"budget";
      *truncated = YES;
    }
  } @finally {
    LusorRestoreAXTimeout(previous);
  }
  NSMutableArray<NSDictionary *> *ordered = [NSMutableArray array];
  for (LusorScrollContainer *container in all) {
    NSValue *span = still[@(container.treeIndex)];
    if (nil == span) {
      continue;
    }
    if ([self span:span ofContainer:container mayBeBorrowedGivenStill:still]) {
      continue;
    }
    NSDictionary *area = [self scrollAreaOf:container span:span.CGPointValue];
    if (nil != area) {
      [ordered addObject:area];
    }
  }
  return ordered.copy;
}

/// YES when `span` may be the position of the scroll view above
/// `container` rather than its own. UIKit answers the attribute for an
/// element from the nearest scroll view at or above it
/// (`-[UIScrollViewAccessibility _accessibilityVisibleScrollArea:]`), so an
/// element that is not itself a scroll view (a WKWebView element) answers
/// with the position of the one above it, e.g. Safari's container's (0, 1):
/// a false end. Judged against the nearest collected container above it and
/// `still`, which holds only spans that were read, passed the range check
/// and stood (not moving):
/// - a ScrollView, Table or CollectionView is a scroll view itself, so its
///   span is its own unless it equals a standing ancestor span;
/// - a WebView may not be one, so its span counts as its own only
///   when the ancestor has a standing span and it differs. No ancestor, or
///   one not read (the cap, the budget, an error or exception, the
///   no-scroll-view answer (2147483647, 0), any span failing the range
///   check) or still moving: no word.
+ (BOOL)span:(NSValue *)span
           ofContainer:(LusorScrollContainer *)container
    mayBeBorrowedGivenStill:(NSDictionary<NSNumber *, NSValue *> *)still
{
  LusorScrollContainer *ancestor = container.scrollAncestor;
  NSValue *above = nil == ancestor ? nil : still[@(ancestor.treeIndex)];
  if (XCUIElementTypeWebView == container.snapshot.elementType) {
    return nil == above || [above isEqualToValue:span];
  }
  return nil != above && [above isEqualToValue:span];
}

/// One scroll read. NO (stop the batch) when the deadline has
/// passed or the read ran into its timeout; otherwise YES, with `*span` the
/// (top, bottom) fractions when plausible, else nil. UIKit answers an
/// element with no scroll view with (2147483647, 0), which the range check
/// rejects.
+ (BOOL)readSpanOf:(id<FBXCElementSnapshot>)snapshot
            client:(FBXCAXClientProxy *)client
          deadline:(NSTimeInterval)deadline
              span:(NSValue *_Nullable *_Nonnull)span
{
  *span = nil;
  NSProcessInfo *processInfo = NSProcessInfo.processInfo;
  NSTimeInterval requested = processInfo.systemUptime;
  if (requested >= deadline) {
    return NO;
  }
  id<FBXCAccessibilityElement> element = snapshot.accessibilityElement;
  if (nil == element) {
    return YES;
  }
  NSDictionary *answer = nil;
  @try {
    answer = [client attributesForElement:element
                               attributes:@[LusorVisibleVerticalScrollAreaAttribute]
                                    error:NULL];
  } @catch (NSException *exception) {
    [FBLogger logFmt:@"Lusor /state: scroll read raised %@", exception.name];
  }
  if (processInfo.systemUptime - requested >= LusorScrollReadTimeout * 0.9) {
    return NO;
  }
  id value = answer[LusorVisibleVerticalScrollAreaAttribute];
  double top = NAN;
  double bottom = NAN;
  if ([value isKindOfClass:NSDictionary.class]) {
    id x = ((NSDictionary *)value)[@"X"];
    id y = ((NSDictionary *)value)[@"Y"];
    if ([x respondsToSelector:@selector(doubleValue)] && [y respondsToSelector:@selector(doubleValue)]) {
      top = [x doubleValue];
      bottom = [y doubleValue];
    }
  } else if ([value isKindOfClass:NSValue.class] && 0 == strcmp([(NSValue *)value objCType], @encode(CGPoint))) {
    CGPoint point = [(NSValue *)value CGPointValue];
    top = point.x;
    bottom = point.y;
  }
  if (isfinite(top) && isfinite(bottom) && top >= -1.0 && top <= 1.0 && bottom >= 0.0 && bottom <= 2.0
      && bottom > top) {
    *span = [NSValue valueWithCGPoint:CGPointMake(top, bottom)];
  }
  return YES;
}

/// The content (points) past the top and the bottom of a visible
/// (top, bottom) span of a container `frame` high. The visible span is the
/// container's bounds, its frame's height, so the content past each edge is
/// that edge's fraction times frame height over span. With insets an edge
/// fraction passes 0 or 1 (no content past it). NO when `frame` has no
/// height.
static BOOL LusorContentPastEdges(CGPoint span, CGRect frame, double *above, double *below)
{
  if (!isfinite(frame.size.height) || frame.size.height <= 0 || span.y <= span.x) {
    return NO;
  }
  double contentHeight = frame.size.height / (span.y - span.x);
  *above = span.x * contentHeight;
  *below = (1.0 - span.y) * contentHeight;
  return YES;
}

+ (nullable NSNumber *)contentOffsetOf:(id<FBXCElementSnapshot>)snapshot
{
  double above = 0;
  double below = 0;
  return [self contentPastEdgesOf:snapshot above:&above below:&below] ? @(above) : nil;
}

+ (BOOL)contentPastEdgesOf:(id<FBXCElementSnapshot>)snapshot above:(double *)above below:(double *)below
{
  FBXCAXClientProxy *client = FBXCAXClientProxy.sharedClient;
  NSNumber *previous = LusorCurrentAXTimeout();
  if (nil == previous || ![client setAXTimeout:LusorScrollReadTimeout error:NULL]) {
    return NO;
  }
  NSValue *span = nil;
  @try {
    [self readSpanOf:snapshot
              client:client
            deadline:NSProcessInfo.processInfo.systemUptime + LusorScrollReadTimeout
                span:&span];
  } @finally {
    LusorRestoreAXTimeout(previous);
  }
  return nil != span && LusorContentPastEdges(span.CGPointValue, snapshot.frame, above, below);
}

+ (BOOL)contentEndsAt:(double)below
{
  return below <= LusorScrollEdgeTolerance;
}

/// YES when `span` says the container is at its top or its end
/// but not both. That is the one claim a scroll still moving can make
/// wrongly (a bounce, a fling just short of the end). Both edges at once is
/// content no taller than the container, which no motion changes; neither
/// edge only vetoes an end.
+ (BOOL)span:(CGPoint)span claimsOneEdgeIn:(CGRect)frame
{
  double above = 0;
  double below = 0;
  if (!LusorContentPastEdges(span, frame, &above, &below)) {
    return NO;
  }
  return (above <= LusorScrollEdgeTolerance) != (below <= LusorScrollEdgeTolerance);
}

/// One container's entry for a standing (top, bottom) span, or
/// nil when its frame has no height.
+ (nullable NSDictionary *)scrollAreaOf:(LusorScrollContainer *)container span:(CGPoint)span
{
  id<FBXCElementSnapshot> snapshot = container.snapshot;
  CGRect frame = snapshot.frame;
  double top = span.x;
  double bottom = span.y;
  double above = 0;
  double below = 0;
  if (!LusorContentPastEdges(span, frame, &above, &below)) {
    return nil;
  }
  NSMutableDictionary *area = [@{
    @"type": [FBElementTypeTransformer shortStringWithElementType:snapshot.elementType] ?: @"",
    @"frame": @{
      @"x": @(round(frame.origin.x * 10) / 10),
      @"y": @(round(frame.origin.y * 10) / 10),
      @"width": @(round(frame.size.width * 10) / 10),
      @"height": @(round(frame.size.height * 10) / 10),
    },
    @"tree_index": @(container.treeIndex),
    @"visible": @[@(round(top * 10000) / 10000), @(round(bottom * 10000) / 10000)],
    @"can_scroll_forward": below > LusorScrollEdgeTolerance ? @YES : @NO,
    @"can_scroll_backward": above > LusorScrollEdgeTolerance ? @YES : @NO,
  } mutableCopy];
  id identifier = LusorMaskTypedSecrets(snapshot.identifier);
  if ([identifier isKindOfClass:NSString.class] && [(NSString *)identifier length] > 0) {
    area[@"identifier"] = identifier;
  }
  if (container.shownIndex > 0) {
    area[@"shown_index"] = @(container.shownIndex);
  }
  return area.copy;
}

/// One snapshot of the whole application tree (timed, and read
/// without a slow screen's exclusion when it keeps one); nil when the
/// application reference is stale.
+ (nullable id<FBXCElementSnapshot>)snapshotOfApplication:(XCUIApplication *)app
                                                     path:(NSString *)path
                                                      log:(LusorReadLog *)log
{
  return [LusorAgentCommands readTreeOfApplication:app path:path screen:nil log:log];
}

+ (BOOL)snapshotHasWindow:(id<FBXCElementSnapshot>)snapshot
{
  for (id<FBXCElementSnapshot> child in snapshot.children) {
    if (XCUIElementTypeWindow == child.elementType) {
      return YES;
    }
  }
  return NO;
}

/// focusedElement / isEditable hints (droidrun-derived side-channel pattern).
/// `fullValue`, when given, replaces the value the snapshot cut;
/// `textLength` is the length (UTF-16 units) of the text reported, or null
/// when `textTruncated` marks a value that was cut and could not be read again.
+ (void)recordFocusedSnapshot:(id<FBXCElementSnapshot>)snapshot
                    fullValue:(nullable NSString *)fullValue
                          cut:(BOOL)cut
                      context:(NSMutableDictionary *)context
{
  XCUIElementType elementType = snapshot.elementType;
  FBXCElementSnapshotWrapper *wrapped = [FBXCElementSnapshotWrapper ensureWrapped:snapshot];
  NSString *className = [FBElementTypeTransformer stringWithElementType:elementType];
  // Reported as the tree reports it (LusorCompressedTree).
  NSString *uid = LusorHasSecretTargets() ? [FBXCElementSnapshotWrapper wdUIDWithSnapshot:snapshot] : nil;
  NSString *text = LusorReportedValue(uid,
                                      XCUIElementTypeSecureTextField == elementType,
                                      LusorMaskTypedSecrets(fullValue ?: wrapped.wdValue) ?: @"",
                                      LusorMaskTypedSecrets(snapshot.placeholderValue) ?: @"");
  // A cut value's length is the prefix's, not the text's, so the
  // total is unknown (null) rather than the prefix length.
  NSMutableDictionary *focused = [@{
    @"text": text,
    @"textLength": cut ? (id)NSNull.null : @(text.length),
    @"className": className ?: @"",
    @"resourceId": LusorMaskTypedSecrets(snapshot.identifier) ?: @"",
  } mutableCopy];
  if (cut) {
    focused[@"textTruncated"] = @YES;
  }
  context[@"focusedElement"] = focused.copy;
  context[@"isEditable"] = @(FBDoesElementSupportInnerText(elementType));
}

/// The focused text input's whole value when the standard snapshot
/// may have cut it (UTF-8 length at `LusorSnapshotValueCutBytes` or more):
/// the element holding keyboard focus is read again with a custom snapshot,
/// which does not cut `value`. Accepted only when that element has the same
/// type and identifier and its value starts with the value already read.
/// nil when no second read is needed (`*cut` NO) or it failed (`*cut` YES).
/// Never for a secure text field: its value is never reported.
+ (nullable NSString *)uncutValueOfFocused:(id<FBXCElementSnapshot>)snapshot
                             inApplication:(XCUIApplication *)app
                                       cut:(BOOL *)cut
{
  *cut = NO;
  XCUIElementType elementType = snapshot.elementType;
  id raw = snapshot.value;
  if (!FBDoesElementSupportInnerText(elementType) || XCUIElementTypeSecureTextField == elementType
      || ![raw isKindOfClass:NSString.class]
      || [(NSString *)raw lengthOfBytesUsingEncoding:NSUTF8StringEncoding] < LusorSnapshotValueCutBytes) {
    return nil;
  }
  *cut = YES;
  @try {
    XCUIElement *active = [app fb_activeElement];
    id<FBXCElementSnapshot> full = nil == active ? nil : [active fb_customSnapshot];
    id fullRaw = full.value;
    BOOL sameIdentifier = [(snapshot.identifier ?: @"") isEqualToString:(full.identifier ?: @"")];
    if (nil == full || full.elementType != elementType || !sameIdentifier
        || ![fullRaw isKindOfClass:NSString.class] || ![(NSString *)fullRaw hasPrefix:(NSString *)raw]) {
      return nil;
    }
    *cut = NO;
    return (NSString *)fullRaw;
  } @catch (NSException *exception) {
    [FBLogger logFmt:@"Lusor /state: focused value re-read raised, keeping the cut value: %@", exception.reason];
    return nil;
  }
}

+ (CGSize)fallbackScreenSizeForOrientation:(UIInterfaceOrientation)orientation
{
  // SpringBoard's frame, which always covers the whole screen:
  // this runner has no launch screen, so everything in its own
  // process (`UIScreen.bounds`, `nativeBounds`) is the legacy 320x480
  // letterbox. SpringBoard's frame is portrait-up, so a landscape app gets
  // it turned, as the main path's frame is; an unknown orientation stays
  // portrait.
  CGSize panel = [self portraitScreenPointsOnMain];
  if (panel.width > 0) {
    return UIInterfaceOrientationIsLandscape(orientation) ? CGSizeMake(panel.height, panel.width) : panel;
  }
  // Last-resort constants (ios-portal parity: iPhone 14 Pro Max points).
  return CGSizeMake(430, 932);
}

static CGSize LusorScreenPoints;
static BOOL LusorScreenPointsQueued;

+ (CGSize)knownScreenPoints
{
  @synchronized (LusorStateBuilder.class) {
    if (LusorScreenPoints.width > 0 || LusorScreenPointsQueued) {
      return LusorScreenPoints;
    }
    LusorScreenPointsQueued = YES;
  }
  dispatch_async(dispatch_get_main_queue(), ^{
    [self portraitScreenPointsOnMain];
    @synchronized (LusorStateBuilder.class) {
      LusorScreenPointsQueued = NO;
    }
  });
  return CGSizeZero;
}

+ (CGSize)portraitScreenPointsOnMain
{
  @synchronized (LusorStateBuilder.class) {
    if (LusorScreenPoints.width > 0) {
      return LusorScreenPoints;
    }
  }
  CGSize panel = CGSizeZero;
  @try {
    panel = XCUIApplication.fb_systemApplication.frame.size;
  } @catch (NSException *exception) {
    [FBLogger logFmt:@"Lusor: SpringBoard's frame could not be read: %@", exception.name];
  }
  CGFloat shortSide = MIN(panel.width, panel.height);
  if (shortSide <= 0) {
    return CGSizeZero;
  }
  CGSize points = CGSizeMake(shortSide, MAX(panel.width, panel.height));
  @synchronized (LusorStateBuilder.class) {
    LusorScreenPoints = points;
  }
  return points;
}

+ (NSDictionary *)degradedPayloadWithAppName:(NSString *)appName packageName:(NSString *)packageName
{
  // No application, so no orientation to read: portrait.
  CGSize size = [self fallbackScreenSizeForOrientation:UIInterfaceOrientationUnknown];
  NSString *safeAppName = appName ?: @"";
  NSString *safePackageName = packageName ?: @"";
  char *json = lusor_runner_build_degraded_state_json(safeAppName.UTF8String,
                                                      safePackageName.UTF8String,
                                                      size.width,
                                                      size.height);
  if (NULL != json) {
    NSData *data = [NSData dataWithBytes:json length:strlen(json)];
    lusor_runner_free_string(json);
    id parsed = [NSJSONSerialization JSONObjectWithData:data options:(NSJSONReadingOptions)0 error:nil];
    if ([parsed isKindOfClass:NSDictionary.class]) {
      return (NSDictionary *)parsed;
    }
  }
  return @{
    @"a11y_tree": @"",
    @"phone_state": @{
      @"currentApp": safeAppName,
      @"packageName": safePackageName,
      @"keyboardVisible": @NO,
      @"isEditable": @NO,
      @"focusedElement": [NSNull null],
    },
    @"device_context": @{
      @"screen_bounds": @{
        @"width": @(lround(size.width)),
        @"height": @(lround(size.height)),
      },
    },
  };
}

@end
