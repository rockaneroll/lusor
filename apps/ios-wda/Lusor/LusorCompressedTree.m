//
//  LusorCompressedTree.m
//  Lusor Driver (agent layer for the WebDriverAgent runner — see README fork notice)
//
//  Line grammar and the full-tree "Other" rule ported from
//  droidrun/ios-portal AccessibilityTree.swift (Timo Beckmann, BSD-style
//  license). The tree is serialised directly from an element snapshot instead
//  of compressing XCUIApplication.debugDescription.
//

#import "LusorCompressedTree.h"

#import <math.h>
#import <XCTest/XCTest.h>

#import "FBElementTypeTransformer.h"
#import "FBXCElementSnapshot.h"
#import "FBXCElementSnapshotWrapper.h"
#import "XCUIElement+FBUID.h"
#import "lusor_ios_runner.h"

@interface LusorCompressedTreeResult ()
@property (nonatomic, copy, readwrite) NSString *text;
@property (nonatomic, readwrite) NSUInteger nodesWalked;
@property (nonatomic, readwrite) NSUInteger nodesEmitted;
@property (nonatomic, readwrite) BOOL keyboardVisible;
@property (nonatomic, strong, readwrite, nullable) id<FBXCElementSnapshot> focusedSnapshot;
@property (nonatomic, readwrite) NSRange focusedValueRange;
@property (nonatomic, copy, readwrite) NSArray<LusorScrollContainer *> *scrollContainers;
@end

const NSUInteger LusorScrollContainerCollectMax = 64;

@interface LusorScrollContainer ()
@property (nonatomic, strong, readwrite) id<FBXCElementSnapshot> snapshot;
@property (nonatomic, readwrite) NSUInteger treeIndex;
@property (nonatomic, readwrite) NSUInteger shownIndex;
@property (nonatomic, readwrite) double onScreenArea;
@property (nonatomic, weak, readwrite, nullable) LusorScrollContainer *scrollAncestor;
@end

@implementation LusorScrollContainer
@end

@implementation LusorCompressedTreeResult
- (instancetype)init
{
  if ((self = [super init])) {
    _focusedValueRange = NSMakeRange(NSNotFound, 0);
    _scrollContainers = @[];
  }
  return self;
}
@end

/// State shared across one serialisation walk.
@interface LusorTreeWalk : NSObject
@property (nonatomic, strong) NSMutableString *out;
@property (nonatomic) BOOL fullTree;
/// Application frame; CGRectNull disables the on-screen test.
@property (nonatomic) CGRect screen;
@property (nonatomic, strong) LusorCompressedTreeResult *result;
/// Scroll containers collected so far (see the result's).
@property (nonatomic, strong) NSMutableArray<LusorScrollContainer *> *scrollContainers;
/// Framed lines the complete tree has written so far, whatever
/// the filter of this walk (LusorScrollContainer.treeIndex).
@property (nonatomic) NSUInteger fullTreeIndex;
/// Framed lines this walk's own tree has written so far
/// (LusorScrollContainer.shownIndex).
@property (nonatomic) NSUInteger shownTreeIndex;
/// The nearest collected container above the node being visited.
@property (nonatomic, weak, nullable) LusorScrollContainer *scrollAncestor;
@end

@implementation LusorTreeWalk
@end

#pragma mark - Helpers

/// Attribute text on one line: nil/NSNull → "", non-strings via -description,
/// line breaks folded to spaces so one element stays one line.
static NSString *LusorSingleLine(id raw)
{
  if (nil == raw || [raw isKindOfClass:NSNull.class]) {
    return @"";
  }
  NSString *text = [raw isKindOfClass:NSString.class] ? (NSString *)raw : [raw description];
  if (0 == text.length) {
    return @"";
  }
  NSCharacterSet *newlines = NSCharacterSet.newlineCharacterSet;
  if (NSNotFound == [text rangeOfCharacterFromSet:newlines].location) {
    return text;
  }
  return [[text componentsSeparatedByCharactersInSet:newlines] componentsJoinedByString:@" "];
}

#pragma mark - Typed-secret registry

const NSUInteger LusorSecretRegistryMax = 256;

/// Mirrors tainted UIDs accepted by the Rust registry for O(1) LusorReportedValue
/// checks while keeping secret value storage and masking exclusively in Rust.
static NSMutableSet<NSString *> *LusorTaintedUIDs = nil;

static NSObject *LusorSecretLock(void)
{
  static NSObject *lock = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    lock = [NSObject new];
    LusorTaintedUIDs = [NSMutableSet set];
  });
  return lock;
}

BOOL LusorRecordSecretWrite(NSString *uid, NSString *value)
{
  if (0 == uid.length) {
    return NO;
  }
  if (lusor_runner_secret_record(uid.UTF8String, (value ?: @"").UTF8String) != 1) {
    return NO;
  }
  @synchronized (LusorSecretLock()) {
    [LusorTaintedUIDs addObject:[uid copy]];
  }
  return YES;
}

BOOL LusorHasSecretTargets(void)
{
  return lusor_runner_secret_has_targets() == 1;
}

NSString *LusorReportedValue(NSString *uid, BOOL secureField, NSString *value, NSString *placeholder)
{
  if (nil != uid) {
    @synchronized (LusorSecretLock()) {
      if ([LusorTaintedUIDs containsObject:uid]) {
        return @"[secure]";
      }
    }
  }
  BOOL empty = 0 == value.length || [value isEqualToString:placeholder];
  return (secureField && !empty) ? @"[secure]" : value;
}

id LusorMaskTypedSecrets(id raw)
{
  if (![raw isKindOfClass:NSString.class] || 0 == [(NSString *)raw length]) {
    return raw;
  }
  // INVARIANT: Rust SecretRegistry always records a non-empty UID alongside any value,
  // so zero targets guarantees zero stored values and skips FFI on hot AX walks.
  if (lusor_runner_secret_has_targets() == 0) {
    return raw;
  }
  NSData *data = [(NSString *)raw dataUsingEncoding:NSUTF8StringEncoding];
  if (nil == data) {
    return @"[secret]";
  }
  size_t outLen = 0;
  uint8_t *masked = lusor_runner_secret_mask_utf8((const uint8_t *)data.bytes, data.length, &outLen);
  if (NULL == masked) {
    return @"[secret]";
  }
  NSString *result = [[NSString alloc] initWithBytes:masked length:outLen encoding:NSUTF8StringEncoding];
  lusor_runner_free_bytes(masked, outLen);
  return result ?: @"[secret]";
}

NSString *LusorTreeLineValue(NSString *uid, BOOL secureField, id raw, NSString *placeholder)
{
  return LusorReportedValue(uid, secureField, LusorSingleLine(LusorMaskTypedSecrets(raw)), placeholder);
}

static BOOL LusorFrameIsFinite(CGRect frame)
{
  return isfinite(frame.origin.x) && isfinite(frame.origin.y)
    && isfinite(frame.size.width) && isfinite(frame.size.height);
}

/// Element types an agent acts on directly; every other type is not.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wswitch-enum"
static BOOL LusorIsInteractiveType(XCUIElementType type)
{
  switch (type) {
    case XCUIElementTypeButton:
    case XCUIElementTypeRadioButton:
    case XCUIElementTypeCheckBox:
    case XCUIElementTypeDisclosureTriangle:
    case XCUIElementTypePopUpButton:
    case XCUIElementTypeComboBox:
    case XCUIElementTypeMenuButton:
    case XCUIElementTypeToolbarButton:
    case XCUIElementTypeKey:
    case XCUIElementTypeLink:
    case XCUIElementTypeIcon:
    case XCUIElementTypeSearchField:
    case XCUIElementTypeTextField:
    case XCUIElementTypeSecureTextField:
    case XCUIElementTypeTextView:
    case XCUIElementTypeDatePicker:
    case XCUIElementTypeSlider:
    case XCUIElementTypeSwitch:
    case XCUIElementTypeToggle:
    case XCUIElementTypePicker:
    case XCUIElementTypePickerWheel:
    case XCUIElementTypeSegmentedControl:
    case XCUIElementTypeStepper:
    case XCUIElementTypeIncrementArrow:
    case XCUIElementTypeDecrementArrow:
    case XCUIElementTypeMenuItem:
    case XCUIElementTypeCell:
    case XCUIElementTypeTab:
    case XCUIElementTypePageIndicator:
      return YES;
    default:
      return NO;
  }
}
#pragma clang diagnostic pop

@implementation LusorCompressedTree

+ (LusorCompressedTreeResult *)treeFromSnapshot:(id<FBXCElementSnapshot>)root fullTree:(BOOL)fullTree
{
  LusorTreeWalk *walk = [LusorTreeWalk new];
  walk.out = [NSMutableString string];
  walk.fullTree = fullTree;
  CGRect screen = root.frame;
  walk.screen = (LusorFrameIsFinite(screen) && !CGRectIsEmpty(screen)) ? screen : CGRectNull;
  walk.result = [LusorCompressedTreeResult new];
  walk.scrollContainers = [NSMutableArray array];
  [self visit:root depth:0 emittedDepth:0 ancestorLabel:@"" ancestorInteractive:NO walk:walk];
  walk.result.text = walk.out.copy;
  walk.result.scrollContainers = walk.scrollContainers;
  return walk.result;
}

#pragma mark - Private

/// Default-filter rule (see the header): on screen, and interactive or
/// carrying visible text. A label-only node is a duplicate when its label
/// equals the nearest emitted ancestor's label, or is contained in it and
/// that ancestor is an interactive control (whose own index covers it).
+ (BOOL)keepActionableType:(XCUIElementType)type
                     frame:(CGRect)frame
                    screen:(CGRect)screen
                     label:(NSString *)label
               placeholder:(NSString *)placeholder
                     value:(NSString *)value
             ancestorLabel:(NSString *)ancestorLabel
       ancestorInteractive:(BOOL)ancestorInteractive
{
  if (!LusorFrameIsFinite(frame) || CGRectIsEmpty(frame)) {
    return NO;
  }
  if (!CGRectIsNull(screen) && !CGRectIntersectsRect(frame, screen)) {
    return NO;
  }
  if (LusorIsInteractiveType(type) || value.length > 0 || placeholder.length > 0) {
    return YES;
  }
  if (0 == label.length) {
    return NO;
  }
  if (0 == ancestorLabel.length) {
    return YES;
  }
  BOOL duplicate = ancestorInteractive
    ? [ancestorLabel containsString:label]
    : [ancestorLabel isEqualToString:label];
  return !duplicate;
}

+ (void)visit:(id<FBXCElementSnapshot>)node
        depth:(NSUInteger)depth
 emittedDepth:(NSUInteger)emittedDepth
ancestorLabel:(NSString *)ancestorLabel
ancestorInteractive:(BOOL)ancestorInteractive
         walk:(LusorTreeWalk *)walk
{
  LusorCompressedTreeResult *result = walk.result;
  result.nodesWalked += 1;

  XCUIElementType type = node.elementType;
  if (XCUIElementTypeKeyboard == type) {
    result.keyboardVisible = YES;
  }
  BOOL keyboardFocused = [node respondsToSelector:@selector(hasKeyboardFocus)] && node.hasKeyboardFocus;
  BOOL focused = keyboardFocused || node.hasFocus;
  BOOL firstFocused = focused && nil == result.focusedSnapshot;
  if (firstFocused) {
    result.focusedSnapshot = node;
  }

  // Typed secrets are masked on the raw attribute, before
  // LusorSingleLine folds line breaks; a tainted element's value is
  // reported by LusorReportedValue.
  NSString *identifier = LusorSingleLine(LusorMaskTypedSecrets(node.identifier));
  NSString *label = LusorSingleLine(LusorMaskTypedSecrets(node.label));
  NSString *placeholder = LusorSingleLine(LusorMaskTypedSecrets(node.placeholderValue));
  NSString *uid = LusorHasSecretTargets() ? [FBXCElementSnapshotWrapper wdUIDWithSnapshot:node] : nil;
  NSString *value = LusorTreeLineValue(uid, XCUIElementTypeSecureTextField == type, node.value, placeholder);
  CGRect frame = node.frame;
  BOOL isRoot = (0 == depth);
  BOOL interactive = LusorIsInteractiveType(type);

  BOOL fullEmit = isRoot || XCUIElementTypeOther != type
    || identifier.length > 0 || label.length > 0 || placeholder.length > 0;
  // The complete tree's [N] for this node (the root line has no
  // frame, so no index), and a scroll container on screen for /state's
  // scroll read.
  if (fullEmit && !isRoot && LusorFrameIsFinite(frame)) {
    walk.fullTreeIndex += 1;
  }
  LusorScrollContainer *collected = nil;
  BOOL scroller = XCUIElementTypeScrollView == type || XCUIElementTypeTable == type
    || XCUIElementTypeCollectionView == type || XCUIElementTypeWebView == type;
  if (scroller && !isRoot && walk.scrollContainers.count < LusorScrollContainerCollectMax
      && LusorFrameIsFinite(frame) && !CGRectIsEmpty(frame)) {
    CGRect shown = CGRectIsNull(walk.screen) ? frame : CGRectIntersection(frame, walk.screen);
    if (!CGRectIsEmpty(shown)) {
      LusorScrollContainer *container = [LusorScrollContainer new];
      container.snapshot = node;
      container.treeIndex = walk.fullTreeIndex;
      container.onScreenArea = shown.size.width * shown.size.height;
      container.scrollAncestor = walk.scrollAncestor;
      [walk.scrollContainers addObject:container];
      collected = container;
    }
  }

  BOOL emit;
  if (isRoot) {
    emit = YES;
  } else if (walk.fullTree) {
    emit = fullEmit;
  } else {
    emit = [self keepActionableType:type
                              frame:frame
                             screen:walk.screen
                              label:label
                        placeholder:placeholder
                              value:value
                      ancestorLabel:ancestorLabel
                ancestorInteractive:ancestorInteractive];
  }
  // The [N] this node's line gets in the returned tree.
  if (emit && !isRoot && LusorFrameIsFinite(frame)) {
    walk.shownTreeIndex += 1;
    collected.shownIndex = walk.shownTreeIndex;
  }

  if (emit) {
    NSMutableString *out = walk.out;
    if (out.length > 0) {
      [out appendString:@"\n"];
    }
    NSUInteger indent = 2 * (walk.fullTree ? depth : emittedDepth);
    if (indent > 0) {
      [out appendString:[@"" stringByPaddingToLength:indent withString:@" " startingAtIndex:0]];
    }
    [out appendString:[FBElementTypeTransformer shortStringWithElementType:type]];
    // The application line carries no frame: indexing it would offer a
    // whole-screen tap target.
    if (!isRoot && LusorFrameIsFinite(frame)) {
      [out appendFormat:@", {{%.1f, %.1f}, {%.1f, %.1f}}",
       frame.origin.x, frame.origin.y, frame.size.width, frame.size.height];
    }
    if (identifier.length > 0) {
      [out appendFormat:@", identifier: '%@'", identifier];
    }
    if (label.length > 0) {
      [out appendFormat:@", label: '%@'", label];
    }
    if (placeholder.length > 0) {
      [out appendFormat:@", placeholderValue: '%@'", placeholder];
    }
    if (value.length > 0) {
      [out appendString:@", value: "];
      if (firstFocused) {
        result.focusedValueRange = NSMakeRange(out.length, value.length);
      }
      [out appendString:value];
    }
    if (node.isSelected) {
      [out appendString:@", Selected"];
    }
    if (!node.isEnabled) {
      [out appendString:@", Disabled"];
    }
    if (keyboardFocused) {
      [out appendString:@", Keyboard Focused"];
    } else if (focused) {
      [out appendString:@", Focused"];
    }
    result.nodesEmitted += 1;
  }

  // The application label is the app name, not a control label, so it never
  // marks a descendant as a duplicate.
  NSString *childAncestorLabel = isRoot ? @"" : (emit ? label : ancestorLabel);
  BOOL childAncestorInteractive = isRoot ? NO : (emit ? interactive : ancestorInteractive);
  NSUInteger childEmittedDepth = emit ? emittedDepth + 1 : emittedDepth;
  LusorScrollContainer *outerScroller = walk.scrollAncestor;
  if (nil != collected) {
    walk.scrollAncestor = collected;
  }
  for (id<FBXCElementSnapshot> child in node.children) {
    @autoreleasepool {
      [self visit:child
              depth:depth + 1
       emittedDepth:childEmittedDepth
      ancestorLabel:childAncestorLabel
ancestorInteractive:childAncestorInteractive
               walk:walk];
    }
  }
  walk.scrollAncestor = outerScroller;
}

@end
