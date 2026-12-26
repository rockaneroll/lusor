import type { LusorPlatform } from './credentials.ts';
import type { LusorDeviceInfo } from './device.ts';
import { LUSOR_ERROR_REASONS } from './errors.ts';

export type LusorOperationUnavailability = Readonly<{
  available: false;
  reason:
    | 'unsupported-platform-leaf'
    | 'unsupported-device-kind'
    | 'unsupported-device-backend'
    | 'unsupported-device-scope'
    | 'unsupported-provider-mode'
    | 'owner-capability-missing'
    | 'provider-session-unavailable';
  hint?: string;
}>;

export type LusorOperationFact =
  | Readonly<{
      available: true;
      subjects?: Readonly<Record<string, Readonly<{ available: true }> | LusorOperationUnavailability>>;
      unlisted?: LusorOperationUnavailability;
    }>
  | LusorOperationUnavailability;

export const AVAILABLE_FACT: LusorOperationFact = Object.freeze({ available: true } as const);

function unavailable(
  reason: LusorOperationUnavailability['reason'],
  hint?: string,
): LusorOperationUnavailability {
  return Object.freeze(
    hint === undefined ? { available: false, reason } : { available: false, reason, hint },
  );
}

const unsupported = (hint?: string): LusorOperationUnavailability =>
  unavailable(LUSOR_ERROR_REASONS.unsupportedProviderMode, hint);

export const LIVE_SESSION_UNAVAILABLE = unavailable(
  LUSOR_ERROR_REASONS.ownerCapabilityMissing,
  'Lusor requires an active provider session for this device.',
);

const LAUNCH_ARGUMENTS_UNAVAILABLE = unsupported(
  'Lusor launches apps without process arguments; open a deep link instead.',
);

const OPEN_APPLICATION_LIVE: LusorOperationFact = Object.freeze({
  available: true,
  subjects: Object.freeze({ launchArguments: LAUNCH_ARGUMENTS_UNAVAILABLE }),
});

const HOVER_UNAVAILABLE = unavailable(
  LUSOR_ERROR_REASONS.unsupportedProviderMode,
  'hover raises pointer hover state and is available on web targets only. On touch platforms use longpress for hold gestures.',
);

const APP_SWITCHER_IOS_UNAVAILABLE = unsupported(
  'Lusor direct recent/app-switcher is supported on Android devices only.',
);

const TV_REMOTE_UNAVAILABLE = unavailable(
  LUSOR_ERROR_REASONS.unsupportedDeviceKind,
  'tv-remote is supported only on TV targets; Lusor drives phones.',
);

export function lusorOperationFacts(
  platform: LusorPlatform,
  live: boolean,
): Readonly<Record<string, LusorOperationFact>> {
  const active = live ? AVAILABLE_FACT : LIVE_SESSION_UNAVAILABLE;
  const openApplication = live ? OPEN_APPLICATION_LIVE : LIVE_SESSION_UNAVAILABLE;
  const appSwitcher = !live
    ? LIVE_SESSION_UNAVAILABLE
    : platform === 'android'
      ? AVAILABLE_FACT
      : APP_SWITCHER_IOS_UNAVAILABLE;

  return Object.freeze({
    ensureReady: active,
    bootTarget: active,
    bootTargetHeadless: unsupported('Headless boot is unavailable for Lusor devices.'),
    shutdownTarget: unsupported('Lusor manages cloud device power lifecycle.'),
    resolveOpenTarget: active,
    prepareApplicationOpen: active,
    openApplication,
    closeApplication: active,
    finalizeApplicationClose: active,
    applyRuntimeHints: unsupported('Runtime hints are not applied to Lusor devices.'),
    clearRuntimeHints: unsupported('Runtime hints are not applied to Lusor devices.'),
    prepareAppleRunner: unsupported('Local Apple runner preparation is unavailable for Lusor devices.'),
    configureProviderPortReverse: unsupported('Lusor does not expose direct port reverse.'),
    captureSnapshot: active,
    captureSnapshotWithoutActiveApp: active,
    captureSnapshotWithCustomActions: unsupported('Custom snapshot actions are available only on local iOS runners.'),
    captureScreenshot: active,
    accessibilityAudit: unsupported('Native accessibility audits are unavailable on Lusor direct sessions.'),
    focusPoint: active,
    typeText: active,
    tapPoint: active,
    longPressPoint: active,
    fillPoint: active,
    tapRef: unsupported('Lusor resolves tapped refs through snapshot coordinates.'),
    fillRef: unsupported('Lusor resolves filled refs through snapshot coordinates.'),
    tapElementSelector: unsupported('Lusor resolves selectors through snapshot coordinates.'),
    hoverPoint: HOVER_UNAVAILABLE,
    hoverRef: HOVER_UNAVAILABLE,
    scrollDirection: active,
    performGesturePlan: active,
    performDirectionalFlingPlan: active,
    performMultiTouchGesturePlan: unsupported('Lusor direct mode supports single-finger swipes only.'),
    performTargetAuthoredDrag: unsupported('Lusor direct mode supports single straight swipes only.'),
    gestureViewport: active,
    readDisplayDensity: unsupported('Lusor does not report display density separately.'),
    back: active,
    home: active,
    appSwitcher,
    actionButton: unsupported('Lusor does not expose the hardware Action Button.'),
    shake: unsupported('Lusor does not expose a shake motion control.'),
    lockScreen: unsupported('Lusor does not expose lock-screen controls.'),
    unlockScreen: unsupported('Lusor does not expose unlock-screen controls.'),
    lockScreenStatus: unsupported('Lusor does not report lock-screen status.'),
    volumeUp: unsupported('Lusor does not expose hardware volume controls.'),
    volumeDown: unsupported('Lusor does not expose hardware volume controls.'),
    power: unsupported('Lusor does not expose a hardware power button.'),
    mute: unsupported('Lusor does not expose a hardware mute switch.'),
    sleep: unsupported('Lusor does not expose a hardware sleep button.'),
    wake: unsupported('Lusor does not expose a hardware wake button.'),
    mediaPlayPause: unsupported('Lusor does not expose hardware media keys.'),
    mediaNext: unsupported('Lusor does not expose hardware media keys.'),
    mediaPrevious: unsupported('Lusor does not expose hardware media keys.'),
    mediaRewind: unsupported('Lusor does not expose hardware media keys.'),
    mediaFastForward: unsupported('Lusor does not expose hardware media keys.'),
    keyboardEnter: active,
    keyboardPress: active,
    keyboardStatus: unsupported('Lusor direct mode does not report keyboard visibility status.'),
    keyboardDismiss: unsupported('Lusor direct mode does not expose a dedicated keyboard dismiss action.'),
    writeClipboard: active,
    readClipboard: unsupported('Lusor direct mode supports setting the clipboard only.'),
    setOrientation: unsupported('Lusor direct mode does not change device orientation.'),
    unlockOrientation: unsupported('Lusor direct mode does not change device orientation.'),
    setViewport: unsupported('Lusor drives real phone displays at their native size.'),
    setSetting: unsupported('Lusor direct mode does not mutate device settings.'),
    readSetting: unsupported('Lusor direct mode does not read device settings.'),
    readTextAtPoint: unsupported('Lusor reads element text from the captured snapshot tree.'),
    findText: unsupported('Lusor searches element text from the captured snapshot tree.'),
    querySelector: unsupported('Lusor queries elements from the captured snapshot tree.'),
    listApps: unsupported('Lusor direct sessions open apps by package or bundle ID.'),
    appState: unsupported('Lusor direct mode does not report foreground app state separately.'),
    deployApp: unsupported('Lusor direct sessions open apps already installed on the device.'),
    materializeAppSource: unsupported('Lusor direct sessions do not materialize local app builds.'),
    deployMaterializedApp: unsupported('Lusor direct sessions do not deploy local app builds.'),
    uninstallApp: unsupported('Lusor direct mode does not uninstall apps.'),
    pullAppGroupFile: unsupported('Lusor does not expose iOS App Group containers.'),
    sendPushNotification: unsupported('Lusor direct mode does not inject push notifications.'),
    triggerAppEvent: unsupported('Lusor direct mode does not trigger custom app events.'),
    readAlert: unsupported('System alerts appear in the captured snapshot tree.'),
    awaitAlert: unsupported('System alerts appear in the captured snapshot tree.'),
    acceptAlert: unsupported('Interact with alert buttons through the snapshot tree.'),
    dismissAlert: unsupported('Interact with alert buttons through the snapshot tree.'),
    voiceOver: unsupported('Lusor does not expose VoiceOver toggles.'),
    setFoldPose: unsupported('Lusor does not expose foldable simulator hinge poses.'),
    sendTelephonyEvent: unsupported('Lusor does not expose emulator telephony console events.'),
    tvRemote: TV_REMOTE_UNAVAILABLE,
    appLogInspect: unsupported('Lusor does not expose an app log stream in direct mode.'),
    appLogDoctor: unsupported('Lusor does not expose an app log stream in direct mode.'),
    appLogStart: unsupported('Lusor does not expose an app log stream in direct mode.'),
    appLogReattach: unsupported('Lusor does not expose an app log stream in direct mode.'),
    appLogCleanup: unsupported('Lusor does not expose an app log stream in direct mode.'),
    networkDump: unsupported('Lusor does not expose live network capture in direct mode.'),
    screenRecordingStart: unsupported('Lusor records interact sessions automatically; inspect them via artifacts.'),
    screenRecordingReattach: unsupported('Lusor records interact sessions automatically; inspect them via artifacts.'),
    screenRecordingCleanup: unsupported('Lusor records interact sessions automatically; inspect them via artifacts.'),
    audioProbeStart: unsupported('Lusor does not expose audio probes.'),
    audioProbeReattach: unsupported('Lusor does not expose audio probes.'),
    audioProbeQuery: unsupported('Lusor does not expose audio probes.'),
    audioProbeCleanup: unsupported('Lusor does not expose audio probes.'),
    perfFrames: unsupported('Lusor does not expose frame profiler counters.'),
    perfMemorySample: unsupported('Lusor does not expose memory profiler counters.'),
    perfMemorySnapshot: unsupported('Lusor does not expose memory snapshots.'),
    perfNativeCaptureStart: unsupported('Lusor does not expose native profiler captures.'),
    perfNativeCaptureReattach: unsupported('Lusor does not expose native profiler captures.'),
    perfNativeCaptureCleanup: unsupported('Lusor does not expose native profiler captures.'),
    perfProfileReport: unsupported('Lusor does not expose profiler reports.'),
    pullDebugCrashes: unsupported('Lusor does not expose physical iOS debug crash pulls.'),
  });
}

export function lusorRuntimeFacts(device: LusorDeviceInfo, live: boolean): Readonly<{
  device: Readonly<{
    family: 'apple' | 'android';
    appleOs?: 'ios';
    kind: 'device';
    target: 'mobile';
    providerMode: 'provider-runtime';
  }>;
  operations: Readonly<Record<string, LusorOperationFact>>;
}> {
  const platform: LusorPlatform = device.platform === 'apple' ? 'ios' : 'android';
  return Object.freeze({
    device: Object.freeze({
      family: device.platform,
      ...(device.appleOs ? { appleOs: device.appleOs } : {}),
      kind: device.kind,
      target: device.target,
      providerMode: 'provider-runtime' as const,
    }),
    operations: lusorOperationFacts(platform, live),
  });
}
