#import "LusorBroadcastController.h"

#include <errno.h>
#include <notify.h>
#include <signal.h>
#include <string.h>

#import <TargetConditionals.h>
#import <UIKit/UIKit.h>
#if !TARGET_OS_TV
#import <ReplayKit/ReplayKit.h>
#endif

#import <QuartzCore/QuartzCore.h>

#import "FBLogger.h"
#import "FBRunLoopSpinner.h"
#import "lusor_ios_runner.h"
#import "XCUIApplication.h"
#import "XCUIApplication+FBHelpers.h"

NSErrorDomain const LusorBroadcastControllerErrorDomain = @"ai.lusor.broadcast.controller";

// The extension's compiled-in video port (LusorBroadcastSampleHandler.m).
static const uint16_t LusorBroadcastVideoPort = 9300;
static const uint16_t LusorBroadcastAudioPort = 9301;
// How long after a timed-out start a late broadcast is still attributed to
// it and rolled back. The picker's own confirmation wait plus the
// start timeout bound how late our start can materialize; anything later is
// not ours to stop.
static const NSTimeInterval LusorBroadcastLateStartWindow = 60.0;
static const NSTimeInterval LusorBroadcastRollbackStopTimeout = 8.0;
// How long a transition's confirmed outcome stands in for a still-stale
// `isCaptured`; the flag normally catches up within seconds.
static const NSTimeInterval LusorBroadcastConfirmedStateWindow = 10.0;
// Published by the extension (LusorBroadcastSampleHandler.m): its
// pid while its stream listeners are up, 0 otherwise.
static const char *const LusorBroadcastLiveNotification = "ai.lusor.broadcast.live";

@interface LusorBroadcastController ()
@property (nonatomic, nullable) UIWindow *pickerWindow;
@property (nonatomic, nullable) RPSystemBroadcastPickerView *pickerView;
@property (atomic) BOOL transitionInProgress;
// Main-queue state.
@property (nonatomic) BOOL desiredBroadcasting;
@property (nonatomic) CFTimeInterval lateStartRollbackDeadline;
@property (nonatomic, copy, nullable) NSString *lastRollbackOutcome;
// Wi-Fi relay to the extension: 1 running, 0 not needed, -1 failed,
// NSNotFound before the first start.
@property (atomic) NSInteger relayState;
@property (atomic) NSInteger audioRelayState;
@property (nonatomic) int extensionLiveToken;
// Main-queue state: the outcome a transition last confirmed through
// the extension's pid, until `isCaptured` agrees or the window passes.
@property (nonatomic, nullable) NSNumber *confirmedCaptured;
@property (nonatomic) CFTimeInterval confirmedCapturedDeadline;
@end

@implementation LusorBroadcastController

+ (instancetype)sharedController
{
  static LusorBroadcastController *controller;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    controller = [self new];
  });
  return controller;
}

- (instancetype)init
{
  if ((self = [super init])) {
    _relayState = NSNotFound;
    _audioRelayState = NSNotFound;
    _extensionLiveToken = NOTIFY_TOKEN_INVALID;
    // Held for the process lifetime: a name's state lives only while someone
    // is registered to it.
    int token = NOTIFY_TOKEN_INVALID;
    if (NOTIFY_STATUS_OK == notify_register_check(LusorBroadcastLiveNotification, &token)) {
      _extensionLiveToken = token;
    }
#if !TARGET_OS_SIMULATOR && !TARGET_OS_TV
    [NSNotificationCenter.defaultCenter addObserver:self
                                           selector:@selector(capturedDidChange:)
                                               name:UIScreenCapturedDidChangeNotification
                                             object:nil];
#endif
  }
  return self;
}

- (BOOL)startWithTimeout:(NSTimeInterval)timeout
     confirmButtonLabels:(nullable NSArray<NSString *> *)confirmButtonLabels
                   error:(NSError **)error
{
#if TARGET_OS_SIMULATOR || TARGET_OS_TV
  return [self fail:error code:LusorBroadcastControllerErrorUnsupported message:@"ReplayKit broadcast upload is available only on a physical iOS device"];
#else
  if (!NSThread.isMainThread) {
    __block BOOL result = NO;
    __block NSError *transitionError = nil;
    dispatch_sync(dispatch_get_main_queue(), ^{
      result = [self startWithTimeout:timeout
                  confirmButtonLabels:confirmButtonLabels
                                error:&transitionError];
    });
    if (!result && nil != error) {
      *error = transitionError;
    }
    return result;
  }
  // Over Wi-Fi the bridge reaches the extension only through this relay;
  // without it a broadcast would run with nobody able to read it.
  if (![self ensureLoopbackRelayWithError:error]) {
    return NO;
  }
  self.desiredBroadcasting = YES;
  self.lateStartRollbackDeadline = 0;
  if (self.effectiveCaptured) {
    return YES;
  }
  NSError *transitionError = nil;
  BOOL started = [self performTransitionExpectingCaptured:YES
                                                  timeout:timeout
                                      confirmButtonLabels:confirmButtonLabels
                                                    error:&transitionError];
  if (!started) {
    // Nobody will consume a broadcast that starts after this answer, so the
    // caller's intent is now idle. A timeout may still materialize late:
    // keep the window in which that late start is rolled back.
    self.desiredBroadcasting = NO;
    if ([transitionError.domain isEqualToString:LusorBroadcastControllerErrorDomain] &&
        transitionError.code == LusorBroadcastControllerErrorTimeout) {
      self.lateStartRollbackDeadline = CACurrentMediaTime() + LusorBroadcastLateStartWindow;
      // The flip may already have happened while the transition was still
      // marked in progress (its notification was ignored then).
      [self capturedDidChange:nil];
    }
    if (nil != error) {
      *error = transitionError;
    }
  }
  return started;
#endif
}

- (BOOL)stopWithTimeout:(NSTimeInterval)timeout
    confirmButtonLabels:(nullable NSArray<NSString *> *)confirmButtonLabels
                  error:(NSError **)error
{
#if TARGET_OS_SIMULATOR || TARGET_OS_TV
  return YES;
#else
  if (!NSThread.isMainThread) {
    __block BOOL result = NO;
    __block NSError *transitionError = nil;
    dispatch_sync(dispatch_get_main_queue(), ^{
      result = [self stopWithTimeout:timeout
                 confirmButtonLabels:confirmButtonLabels
                               error:&transitionError];
    });
    if (!result && nil != error) {
      *error = transitionError;
    }
    return result;
  }
  self.desiredBroadcasting = NO;
  if (!self.effectiveCaptured) {
    // Nothing is broadcasting now. A late start still owed to a timed-out
    // start keeps its rollback window, so it is stopped when it appears.
    return YES;
  }
  BOOL stopped = [self performTransitionExpectingCaptured:NO
                                                  timeout:timeout
                                      confirmButtonLabels:confirmButtonLabels
                                                    error:error];
  if (stopped) {
    self.lateStartRollbackDeadline = 0;
  }
  return stopped;
#endif
}

- (NSString *)relayStateName:(NSInteger)state
{
  return 1 == state ? @"running" : (0 == state ? @"not-needed" : (-1 == state ? @"failed" : @"unstarted"));
}

- (NSDictionary<NSString *, id> *)statusDictionary
{
  if (!NSThread.isMainThread) {
    __block NSDictionary<NSString *, id> *status = nil;
    dispatch_sync(dispatch_get_main_queue(), ^{
      status = [self statusDictionary];
    });
    return status;
  }
  NSInteger relay = self.relayState;
  NSInteger audioRelay = self.audioRelayState;
  return @{
    @"state": self.effectiveCaptured ? @"broadcasting" : @"idle",
    // Diagnostic: our extension has published a pid that still
    // exists. Not authoritative outside a transition; `state` is.
    @"extension": [self livePublishedPid:NULL] ? @"live" : @"idle",
    // What the last start/stop asked for. `state` broadcasting
    // while `desired` is idle is a broadcast being converged, or a capture
    // that is not ours (mirroring, the user's own recording).
    @"desired": self.desiredBroadcasting ? @"broadcasting" : @"idle",
    @"lateStartRollbackPending": @(self.lateStartRollbackDeadline > CACurrentMediaTime()),
    @"lastRollback": self.lastRollbackOutcome ?: [NSNull null],
    @"transitionInProgress": @(self.transitionInProgress),
    @"preferredExtension": [self extensionBundleIdentifier],
    @"wifiRelay": [self relayStateName:relay],
    @"video": @{
      @"codec": @"h264",
      // A bounding box, not the encoded size: the extension fits each frame's
      // aspect ratio inside it (a portrait iPhone encodes as e.g. 590x1280).
      // The encoded size is in the stream's SPS.
      @"width": @1280,
      @"height": @720,
      @"scaling": @"fit",
      @"fps": @15,
      @"port": @9300,
      @"framing": @"scrcpy",
    },
    @"audio": @{
      @"codec": @"aac-lc",
      @"sampleRate": @48000,
      @"port": @9301,
      @"framing": @"scrcpy",
      @"wifiRelay": [self relayStateName:audioRelay],
    },
  };
}

#if !TARGET_OS_SIMULATOR && !TARGET_OS_TV
- (BOOL)performTransitionExpectingCaptured:(BOOL)expected
                                   timeout:(NSTimeInterval)timeout
                       confirmButtonLabels:(nullable NSArray<NSString *> *)confirmButtonLabels
                                     error:(NSError **)error
{
  if (self.transitionInProgress) {
    return [self fail:error code:LusorBroadcastControllerErrorPresentation message:@"Another ReplayKit transition is already in progress"];
  }
  self.transitionInProgress = YES;
  // What the extension had published before this transition. Only
  // a change from it counts, so a pid left behind by a crashed extension (and
  // possibly reused by another process) can never confirm a start.
  uint64_t pidAtBegin = 0;
  (void)[self readPublishedPid:&pidAtBegin];
  BOOL extensionWasLive = [self pidExists:pidAtBegin];
  XCUIApplication *runner = nil;
  XCUIApplication *previous = nil;
  @try {
    runner = [[XCUIApplication alloc] initWithBundleIdentifier:NSBundle.mainBundle.bundleIdentifier];
    previous = XCUIApplication.fb_activeApplication;
    if (![previous.bundleID isEqualToString:runner.bundleID]) {
      [runner activate];
    }

    if (![self presentSystemPickerWithError:error]) {
      return NO;
    }

    NSArray<NSString *> *labels = confirmButtonLabels.count > 0
      ? confirmButtonLabels
      : (expected
        ? @[@"Start Broadcast", @"Start"]
        : @[@"Stop Broadcast", @"Stop"]);
    XCUIElement *confirmation = [self firstExistingButtonWithLabels:labels
                                                             apps:@[XCUIApplication.fb_systemApplication, runner]
                                                          timeout:5.0];
    if (nil != confirmation) {
      // Uses XCTest's public element action rather than the retained
      // pointer-record implementation; streaming remains decoupled from verbs.
      [confirmation tap];
    }

    NSTimeInterval wait = timeout > 0 ? timeout : 20.0;
    // SpringBoard's overlay deactivates this scene, so `isCaptured` only
    // updates once the overlay closes, after this wait. The
    // extension's own published pid is read instead, and only as a change
    // from what it was when this transition began:
    // - start: a new, existing pid (or `isCaptured`, as before);
    // - stop of a broadcast whose extension we saw live: that pid withdrawn
    //   or gone. Anything else (state unreadable, extension never published,
    //   a capture that is not ours) falls back to `isCaptured`.
    BOOL reached = [[[[FBRunLoopSpinner new] timeout:wait] interval:0.2] spinUntilTrue:^BOOL{
      if (UIScreen.mainScreen.isCaptured == expected) {
        return YES;
      }
      uint64_t pid = 0;
      if (expected) {
        return [self livePublishedPid:&pid] && pid != pidAtBegin;
      }
      if (!extensionWasLive) {
        return NO;
      }
      uint64_t current = 0;
      if (![self readPublishedPid:&current]) {
        return NO;
      }
      return current != pidAtBegin || ![self pidExists:pidAtBegin];
    }];
    // Until `isCaptured` catches up, the outcome just confirmed is the state
    // a back-to-back start or stop must see.
    self.confirmedCaptured = reached ? @(expected) : nil;
    self.confirmedCapturedDeadline = CACurrentMediaTime() + LusorBroadcastConfirmedStateWindow;
    if (!reached) {
      NSString *message = expected
        ? @"ReplayKit did not begin broadcasting before the timeout; confirm extension signing and first-run consent on the device"
        : @"ReplayKit did not stop broadcasting before the timeout";
      return [self fail:error code:LusorBroadcastControllerErrorTimeout message:message];
    }
    return YES;
  } @finally {
    [self dismissPicker];
    if (nil != previous && ![previous.bundleID isEqualToString:runner.bundleID]) {
      [previous activate];
    }
    self.transitionInProgress = NO;
  }
}

- (BOOL)presentSystemPickerWithError:(NSError **)error
{
  [self dismissPicker];
  UIWindowScene *scene = nil;
  for (UIScene *candidate in UIApplication.sharedApplication.connectedScenes) {
    if ([candidate isKindOfClass:UIWindowScene.class] &&
        candidate.activationState == UISceneActivationStateForegroundActive) {
      scene = (UIWindowScene *)candidate;
      break;
    }
  }
  UIWindow *window = nil != scene
    ? [[UIWindow alloc] initWithWindowScene:scene]
    : [[UIWindow alloc] initWithFrame:CGRectMake(0, 0, 2, 2)];
  window.frame = CGRectMake(0, 0, 2, 2);
  window.alpha = 0.02;
  window.rootViewController = [UIViewController new];

  RPSystemBroadcastPickerView *picker = [[RPSystemBroadcastPickerView alloc] initWithFrame:window.bounds];
  picker.preferredExtension = [self extensionBundleIdentifier];
  picker.showsMicrophoneButton = NO;
  [window.rootViewController.view addSubview:picker];
  self.pickerWindow = window;
  self.pickerView = picker;
  [window makeKeyAndVisible];

  UIButton *button = [self firstButtonInView:picker];
  if (nil == button) {
    [self dismissPicker];
    return [self fail:error code:LusorBroadcastControllerErrorPresentation message:@"RPSystemBroadcastPickerView did not expose its trigger button"];
  }
  [button sendActionsForControlEvents:UIControlEventTouchUpInside];
  [FBLogger logFmt:@"Presented ReplayKit picker for %@", picker.preferredExtension];
  return YES;
}

- (nullable XCUIElement *)firstExistingButtonWithLabels:(NSArray<NSString *> *)labels
                                                   apps:(NSArray<XCUIApplication *> *)apps
                                                timeout:(NSTimeInterval)timeout
{
  __block XCUIElement *result = nil;
  [[[[FBRunLoopSpinner new] timeout:timeout] interval:0.15] spinUntilTrue:^BOOL{
    for (XCUIApplication *app in apps) {
      for (NSString *label in labels) {
        XCUIElement *candidate = app.buttons[label];
        if (candidate.exists) {
          result = candidate;
          return YES;
        }
      }
    }
    return NO;
  }];
  return result;
}

- (nullable UIButton *)firstButtonInView:(UIView *)view
{
  if ([view isKindOfClass:UIButton.class]) {
    return (UIButton *)view;
  }
  for (UIView *child in view.subviews) {
    UIButton *button = [self firstButtonInView:child];
    if (nil != button) {
      return button;
    }
  }
  return nil;
}

- (void)dismissPicker
{
  self.pickerWindow.hidden = YES;
  self.pickerView = nil;
  self.pickerWindow = nil;
}
#endif

/// `isCaptured`, except just after a transition confirmed its outcome through
/// the extension's pid: that outcome stands until the flag agrees or the
/// window passes. Main queue.
- (BOOL)effectiveCaptured
{
  BOOL captured = UIScreen.mainScreen.isCaptured;
  NSNumber *confirmed = self.confirmedCaptured;
  if (nil == confirmed) {
    return captured;
  }
  // A confirmed start whose extension has since gone stands no longer.
  if (captured == confirmed.boolValue ||
      CACurrentMediaTime() > self.confirmedCapturedDeadline ||
      (confirmed.boolValue && ![self livePublishedPid:NULL])) {
    self.confirmedCaptured = nil;
    return captured;
  }
  return confirmed.boolValue;
}

/// The extension's published state: its pid while its stream
/// listeners are up, 0 otherwise. NO when the state cannot be read.
- (BOOL)readPublishedPid:(uint64_t *)pid
{
  *pid = 0;
  return NOTIFY_TOKEN_INVALID != self.extensionLiveToken &&
    NOTIFY_STATUS_OK == notify_get_state(self.extensionLiveToken, pid);
}

/// A process with this pid exists (EPERM: it exists but is not ours to
/// signal). Existence, not identity: callers only trust a pid that changed.
- (BOOL)pidExists:(uint64_t)pid
{
  if (0 == pid || pid > INT32_MAX) {
    return NO;
  }
  return 0 == kill((pid_t)pid, 0) || EPERM == errno;
}

/// The published pid is non-zero and that process exists.
- (BOOL)livePublishedPid:(nullable uint64_t *)pidOut
{
  uint64_t pid = 0;
  BOOL live = [self readPublishedPid:&pid] && [self pidExists:pid];
  if (NULL != pidOut) {
    *pidOut = live ? pid : 0;
  }
  return live;
}

#if !TARGET_OS_SIMULATOR && !TARGET_OS_TV
- (BOOL)ensureLoopbackRelayWithError:(NSError **)error
{
  NSInteger state = self.relayState;
  if (1 != state && 0 != state) {
    char failure[256] = {0};
    int32_t relay = lusor_broadcast_loopback_relay_start(LusorBroadcastVideoPort, failure, sizeof(failure));
    self.relayState = relay;
    if (relay < 0) {
      NSString *reason = strlen(failure) > 0 ? @(failure) : @"the relay could not bind";
      return [self fail:error
                   code:LusorBroadcastControllerErrorRelay
                message:[NSString stringWithFormat:@"The broadcast would be unreachable over Wi-Fi: %@", reason]];
    }
  }
  if (1 != self.relayState) {
    self.audioRelayState = 0;
    return YES;
  }
  if (1 != self.audioRelayState) {
    char audioFailure[256] = {0};
    int32_t audioRelay = lusor_broadcast_loopback_relay_start(LusorBroadcastAudioPort, audioFailure, sizeof(audioFailure));
    self.audioRelayState = audioRelay;
    if (audioRelay < 0) {
      [FBLogger logFmt:@"The broadcast's sound is unreachable over Wi-Fi: %s",
       strlen(audioFailure) > 0 ? audioFailure : "the relay could not bind"];
    }
  }
  return YES;
}

/// A broadcast that begins after its start already answered
/// "timeout" has no consumer. Inside the bounded window it is ours and is
/// stopped; outside it, or while the caller wants a broadcast, it is left
/// alone. Posted on the main queue.
- (void)capturedDidChange:(NSNotification *)notification
{
  (void)notification;
  if (!UIScreen.mainScreen.isCaptured ||
      self.desiredBroadcasting ||
      self.transitionInProgress ||
      self.lateStartRollbackDeadline <= CACurrentMediaTime()) {
    return;
  }
  self.lateStartRollbackDeadline = 0;
  [FBLogger log:@"ReplayKit began broadcasting after its start timed out; rolling it back"];
  // Not inside the notification callout: the stop presents the picker and
  // spins the run loop.
  dispatch_async(dispatch_get_main_queue(), ^{
    if (!UIScreen.mainScreen.isCaptured || self.desiredBroadcasting || self.transitionInProgress) {
      self.lastRollbackOutcome = @"skipped";
      return;
    }
    NSError *stopError = nil;
    BOOL stopped = [self performTransitionExpectingCaptured:NO
                                                    timeout:LusorBroadcastRollbackStopTimeout
                                        confirmButtonLabels:nil
                                                      error:&stopError];
    self.lastRollbackOutcome = stopped ? @"stopped" : @"failed";
    if (!stopped) {
      [FBLogger logFmt:@"ReplayKit late-start rollback failed: %@", stopError.localizedDescription];
    }
  });
}
#endif

- (NSString *)extensionBundleIdentifier
{
  NSString *override = NSProcessInfo.processInfo.environment[@"LUSOR_BROADCAST_EXTENSION_ID"];
  return override.length > 0
    ? override
    : [NSBundle.mainBundle.bundleIdentifier stringByAppendingString:@".broadcast"];
}

- (BOOL)fail:(NSError **)error code:(LusorBroadcastControllerError)code message:(NSString *)message
{
  if (nil != error) {
    *error = [NSError errorWithDomain:LusorBroadcastControllerErrorDomain
                                 code:code
                             userInfo:@{NSLocalizedDescriptionKey: message}];
  }
  return NO;
}

@end
