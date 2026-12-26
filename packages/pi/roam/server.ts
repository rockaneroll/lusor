import {
  type Admission,
  type Admit,
  type AdmitSelf,
  allow,
  BACKGROUND_CONTEXT,
  constant,
  type Context,
  contribute,
  type Ctx,
  defineFacet,
  deny,
  forbidden,
  invalid,
  nul,
  obj,
  type PiRoamPrincipal,
  type Reference,
  reportError,
  type SessionId,
  type Static,
  str,
  type ThingId,
  union,
  untilAborted,
  type Watchable,
} from "@earendil-works/pi-roam/v1";
import { MANAGE, switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { callerOfPrincipal, givesTo, Http, thingServer } from "@earendil-works/pi-roam/v1/server";
import { MAX_SECRET_VALUE_BYTES, Secrets, valueUnavailable, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { ShellVariableFollowers } from "@earendil-works/pi-roam/v1/server/shell-env";
import {
  buildCloudConfigKey,
  CloudConfigValidationError,
  createShellEnvStore,
  createThingSecretReconciler,
  describeCloudConfig,
  EMPTY_CLOUD_CONFIG,
  FOLLOWED_SHELL_VARS,
  nonEmptyValue,
  resolveRuntimeEnvValues,
  stripCloudCredentialsFromEnv,
  type StoredCloudConfig,
  URL_CHANGE_REQUIRES_API_KEY_MESSAGE,
  validateCloudBaseUrl,
} from "./config.ts";
import { LUSOR_SWITCHES, type LusorToolsId, LusorToolsKind } from "./contract.ts";
import { sanitizeSecret } from "./format.ts";
import {
  discoverLocalStreamDevices,
  localPhoneNotReady,
  mapCloudTapPoint,
  parseImageDimensions,
  queryLocalScreenSize,
  sendLocalKey,
  sendLocalTap,
  startCloudFrameStream,
  startCloudWatchFrameStream,
  startLocalFrameStream,
  type CloudDisplayGeometry,
  type LocalStreamDevice,
  type LocalStreamHandle,
  type Size2D,
} from "./live-stream.ts";
import {
  applyCloudGeometryUpdate,
  assertBoundSelection,
  captureBoundCloudScreenshot,
  createSessionLiveTracker,
  evaluateLiveViewAdmission,
  extractLiveViewToken,
  isCloudTapReady,
  isLiveTaskActive,
  LIVE_VIEW_CSP,
  LiveViewPermissionError,
  LiveViewValidationError,
  MAX_LIVE_FRAME_BYTES,
  pairCloudFrameGeometry,
  recordCloudFramePairing,
  resolveCloudFrameDeviceBinding,
  resolveCloudIdleWatchDecision,
  resolveCloudLiveViewBootstrap,
  runBoundCloudControl,
  selectBoundLiveFrame,
  stopTrackedLiveTask,
  validateLiveViewUrl,
  type CloudControlStateSnapshot,
  type CloudGeometryRecord,
  type CloudWorkspaceRecord,
  type LiveFrameRecord,
} from "./live-tracker.ts";
import { type CloudDevice, DEFAULT_API_URL, formatCloudControlError, LusorCloudClient } from "./lusor-client.ts";
import { LiveDeviceSchema, LiveViewStateSchema, LusorCloudConfig, LusorLiveView, LusorService } from "./own.ts";
import { lusorPlugin } from "./plugin.ts";
import { createLusorService, type LusorCallOptions, type ResolvedRuntimeEnv } from "./service.ts";

const KNOWN_SWITCHES = [...LUSOR_SWITCHES, MANAGE] as const;
const inKindOrder = (names: readonly string[]) => KNOWN_SWITCHES.filter((name) => names.includes(name));

const StoredCloudConfigSchema = obj({
  secretToken: union([str({ min: 1, max: 200 }), nul()]),
  baseUrl: union([str({ min: 1, max: 2048 }), nul()]),
});

const LusorSwitches = lusorPlugin.thingValue(LusorToolsKind, "switches", switchesValue(LUSOR_SWITCHES));
const LusorCloudConfigValue = lusorPlugin.thingValue(LusorToolsKind, "cloud-config", {
  version: 1,
  schema: StoredCloudConfigSchema,
  empty: EMPTY_CLOUD_CONFIG,
});

const SECRET_DECODER = new TextDecoder("utf-8", { fatal: true });

const CONFIG_READ = allow({});
const CONFIG_EDIT = allow({ granted: ["edit"] });
const CONFIG_DENIED: Admission<never> = deny("lusor: not available here");
const WORKER_DENIED: Admission<never> = deny("lusor: a session's agents only");
const LIVE_VIEW_PERSON_DENIED: Admission<never> = deny("lusor: live view is available to signed-in people only");

type LiveDevice = Static<typeof LiveDeviceSchema>;
type LiveViewState = Static<typeof LiveViewStateSchema>;

function mapCloudDevice(device: CloudDevice): LiveDevice {
  const platform = device.platform?.toLowerCase() === "ios" ? "ios" : "android";
  const tierLabel = device.tier === "cloud_managed" ? (platform === "ios" ? "Cloud iPhone" : "Cloud Android") : "Connected phone";
  const detailParts = [tierLabel, device.androidVersion?.trim() || undefined].filter((part): part is string => Boolean(part));
  return {
    id: device.id,
    name: device.name?.trim() || device.id,
    platform,
    mode: "cloud",
    kind: "cloud",
    route: "cloud",
    connected: device.connected === true,
    state: device.connected ? "online" : "offline",
    ...(detailParts.length > 0 ? { detail: detailParts.join(" · ") } : {}),
  };
}

function mapLocalDevice(device: LocalStreamDevice): LiveDevice {
  return {
    id: device.id,
    name: device.name,
    platform: device.platform,
    mode: "local",
    kind: device.kind,
    route: device.route,
    connected: device.connected,
    state: device.state,
    ...(device.detail !== undefined ? { detail: device.detail } : {}),
    ...(device.wdaUrl !== undefined ? { wdaUrl: device.wdaUrl } : {}),
    ...(device.udid !== undefined ? { udid: device.udid } : {}),
  };
}

function combineSignals(...signals: readonly (AbortSignal | undefined)[]): AbortSignal {
  const active = signals.filter((signal): signal is AbortSignal => signal !== undefined);
  if (active.length === 1) return active[0]!;
  return AbortSignal.any(active);
}

function formatRedactedStreamError(
  error: unknown,
  secretsToRedact: readonly (string | null | undefined)[] = [],
): string {
  let message = error instanceof Error ? error.message : String(error);
  for (const secret of secretsToRedact) {
    if (secret) message = sanitizeSecret(message, secret);
  }
  message = message.replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]");
  message = message.replace(/lus_[A-Za-z0-9_-]+/g, "[REDACTED]");
  const trimmed = message.trim();
  return trimmed.length > 0 ? trimmed : "Live stream stopped unexpectedly.";
}

const admitLiveView: Admit<typeof LusorLiveView, PiRoamPrincipal> = ({ session }, principal, self) => {
  if (principal.kind !== "person") return constant(LIVE_VIEW_PERSON_DENIED);
  const caller = callerOfPrincipal(principal);
  return self.derive([givesTo(self, session, caller)], ([answers]) => {
    const decision = evaluateLiveViewAdmission(principal, answers, LusorToolsKind.name);
    if (decision.kind === "deny") return deny(decision.reason);
    return allow({
      thing: decision.thing as ThingId,
      canControl: decision.canControl,
      granted: decision.canControl ? ["control"] : [],
    });
  });
};

const admitCloudConfig: Admit<typeof LusorCloudConfig, PiRoamPrincipal> = ({ workspace, thing }, principal, self) => {
  if (principal.kind !== "person") return constant(CONFIG_DENIED);
  const caller = callerOfPrincipal(principal);
  return self.derive([givesTo(self, workspace, caller)], ([answers]) => {
    const answer = Object.hasOwn(answers, thing) ? answers[thing] : undefined;
    if (answer === undefined || answer.kind !== LusorToolsKind.name || !answer.ticks.includes("read")) {
      return CONFIG_DENIED;
    }
    return answer.ticks.includes("edit") ? CONFIG_EDIT : CONFIG_READ;
  });
};

function admitLusorWorker(
  { thing }: { readonly thing: ThingId },
  principal: PiRoamPrincipal,
  self: AdmitSelf,
): Watchable<Admission<{ readonly session: SessionId }>> {
  if (principal.kind !== "worker") return constant(WORKER_DENIED);
  const caller = callerOfPrincipal(principal);
  const allowed = allow({ session: principal.session });
  return self.derive([givesTo(self, principal.session, caller)], ([answers]) => {
    const answer = Object.hasOwn(answers, thing) ? answers[thing] : undefined;
    if (answer === undefined || answer.kind !== LusorToolsKind.name || !answer.ticks.includes("use")) {
      return WORKER_DENIED;
    }
    return allowed;
  });
}

export default defineFacet((host) => {
  const shellEnv = createShellEnvStore();
  const service = createLusorService();
  const liveTracker = createSessionLiveTracker();
  const secretReconciler = createThingSecretReconciler<ThingId, Ctx<PiRoamPrincipal>, Context>({
    onCleanupError: (what, error, ctx) => {
      reportError(what, error, ctx);
    },
  });

  const buildRuntime = (
    thing: ThingId,
    saved: StoredCloudConfig,
    secrets: Reference<typeof Secrets>,
    ctx: Context,
  ): Required<ResolvedRuntimeEnv> & { readonly apiBaseUrl: string | null } => {
    const shell = shellEnv.snapshot();
    // INVARIANT: Keep vault secrets out of localEnv so child CLI processes never inherit decrypted vault keys.
    const localEnv = resolveRuntimeEnvValues(saved, shell, process.env);
    const savedToken = nonEmptyValue(saved.secretToken);
    const hasCloudApiKey = Boolean(savedToken) || Boolean(nonEmptyValue(localEnv.LUSOR_API_KEY));
    const rawBaseUrl = savedToken !== undefined ? nonEmptyValue(saved.baseUrl) : nonEmptyValue(localEnv.LUSOR_API_URL);
    let apiBaseUrl: string | null = DEFAULT_API_URL;
    if (rawBaseUrl !== undefined) {
      try {
        apiBaseUrl = validateCloudBaseUrl(rawBaseUrl);
      } catch {
        apiBaseUrl = null;
      }
    }

    return {
      env: localEnv,
      hasCloudApiKey,
      apiBaseUrl,
      withCloudClient: async (fn) => {
        // INVARIANT: Validate the effective API URL before decrypting any saved vault key or issuing requests.
        const effectiveBaseUrl = rawBaseUrl !== undefined ? validateCloudBaseUrl(rawBaseUrl) : DEFAULT_API_URL;
        if (savedToken !== undefined) {
          let enteredCallback = false;
          try {
            return await withSecret(
              secrets,
              { thing, token: savedToken },
              async (bytes) => {
                const apiKey = SECRET_DECODER.decode(bytes).trim();
                if (!apiKey) {
                  throw new Error(
                    "The saved Lusor API key is empty. Save a valid key in Pi Roam Settings -> Lusor Phone Use.",
                  );
                }
                enteredCallback = true;
                return await fn(new LusorCloudClient({ apiKey, baseUrl: effectiveBaseUrl }));
              },
              ctx,
            );
          } catch (error) {
            if (!enteredCallback && valueUnavailable(error)) {
              throw new Error(
                "The saved Lusor API key could not be read from Pi Roam's vault. Save it again or remove it in Pi Roam Settings -> Lusor Phone Use.",
              );
            }
            throw error;
          }
        }
        return await fn(new LusorCloudClient({ apiKey: localEnv.LUSOR_API_KEY, baseUrl: effectiveBaseUrl }));
      },
    };
  };

  contribute(host, lusorPlugin.id("live-view-csp"), (self) => {
    self.contribute(Http, { csp: LIVE_VIEW_CSP });
  });

  const shellEnvFollowerId = lusorPlugin.id("shell-env");
  contribute(host, shellEnvFollowerId, (self) => {
    const names = self.writable<readonly string[]>(FOLLOWED_SHELL_VARS);
    self.contribute(ShellVariableFollowers, [
      {
        follower: shellEnvFollowerId,
        names,
        changed: async (name, value) => {
          shellEnv.changed(name, value);
        },
        notFollowed: async (notFollowedNames) => {
          shellEnv.notFollowed(notFollowedNames);
        },
      },
    ]);
  });

  thingServer(host, LusorToolsKind, {
    values: [LusorSwitches, LusorCloudConfigValue],
    implement: ({ thing, self }) => {
      const switches = LusorSwitches.at(self, thing);
      const stored = LusorCloudConfigValue.at(self, thing);
      const secrets = self.get(Secrets, {});
      self.onLive(async (ctx) => {
        try {
          await secretReconciler.reconcileStartup(thing, secrets, () => stored.value.value.secretToken, ctx);
        } catch (error) {
          if (ctx.abortSignal?.aborted) return;
          throw error;
        }
      });
      return {
        disabled: () => self.derive([switches.value], ([off]) => inKindOrder(off)),
        switchTool: async ({ tool, on }: { readonly tool: string; readonly on: boolean }, ctx: Ctx<PiRoamPrincipal>) => {
          let written: (typeof KNOWN_SWITCHES)[number][] = [];
          await switches.update((off) => {
            written = inKindOrder(on ? off.filter((name) => name !== tool) : [...off, tool]);
            return written;
          }, ctx);
          return written;
        },
      };
    },
    making: async ({ thing, input }, ctx) => {
      await LusorSwitches.start(thing, inKindOrder(input.disabled), ctx);
    },
    deleted: async (thing) => {
      secretReconciler.forget(thing);
    },
  });

  host.serve(
    LusorCloudConfig,
    ({ thing }, _principal, _admitted, self) => {
      const toolsThing = thing as LusorToolsId;
      const stored = LusorCloudConfigValue.at(self, toolsThing);
      const secrets = self.get(Secrets, {});
      const shellRevision = self.writable(shellEnv.revision());
      self.onLive(async (ctx) => {
        const unsubscribe = shellEnv.subscribe(() => {
          shellRevision.set(shellEnv.revision());
        });
        shellRevision.set(shellEnv.revision());
        await untilAborted(ctx).finally(unsubscribe);
      });

      const currentState = (saved: StoredCloudConfig) => describeCloudConfig(saved, shellEnv.snapshot(), process.env);
      const configStore = {
        current: () => stored.value.value,
        update: (fn: (current: StoredCloudConfig) => StoredCloudConfig, ctx: Ctx<PiRoamPrincipal>) => stored.update(fn, ctx),
      };

      return {
        config: self.derive([stored.value, shellRevision], ([saved]) => currentState(saved)),
        saveConfig: async ({ apiKey, baseUrl }, ctx) => {
          let nextBaseUrl: string | null | undefined;
          if (baseUrl !== undefined) {
            const trimmedUrl = baseUrl.trim();
            if (trimmedUrl === "") {
              nextBaseUrl = null;
            } else {
              try {
                nextBaseUrl = validateCloudBaseUrl(trimmedUrl);
              } catch (error) {
                throw invalid("args", error instanceof Error ? error.message : "Invalid API URL.");
              }
            }
          }

          let nextApiKey: string | undefined;
          if (apiKey !== undefined) {
            const trimmedKey = apiKey.trim();
            if (trimmedKey.length === 0) {
              throw invalid("args", "API key must not be empty.");
            }
            if (/[\r\n\0]/.test(trimmedKey)) {
              throw invalid("args", "API key must not contain line breaks or control characters.");
            }
            if (Buffer.byteLength(trimmedKey, "utf8") > MAX_SECRET_VALUE_BYTES) {
              throw invalid("args", "API key is too large.");
            }
            nextApiKey = trimmedKey;
          }
          if (nextApiKey !== undefined && nextBaseUrl === undefined) {
            throw invalid("args", "Include the API URL (or an empty string for default) when saving an API key.");
          }
          if (
            nextApiKey === undefined &&
            nextBaseUrl !== undefined &&
            nextBaseUrl !== stored.value.value.baseUrl &&
            (stored.value.value.secretToken !== null || nextBaseUrl !== null)
          ) {
            throw invalid("args", URL_CHANGE_REQUIRES_API_KEY_MESSAGE);
          }

          let written: StoredCloudConfig;
          try {
            written = await secretReconciler.saveConfig(
              {
                thing,
                vault: secrets,
                store: configStore,
                apiKey: nextApiKey,
                baseUrl: nextBaseUrl,
                cleanupCtx: BACKGROUND_CONTEXT,
              },
              ctx,
            );
          } catch (error) {
            if (error instanceof CloudConfigValidationError) {
              throw invalid("args", error.message);
            }
            throw error;
          }
          return currentState(written);
        },
        clearApiKey: async (_args, ctx) => {
          const written = await secretReconciler.clearApiKey(
            {
              thing,
              vault: secrets,
              store: configStore,
              cleanupCtx: BACKGROUND_CONTEXT,
            },
            ctx,
          );
          return currentState(written);
        },
      };
    },
    { admit: admitCloudConfig, untraced: true },
  );

  host.serve(
    LusorService,
    ({ thing }, _principal, admitted, self) => {
      const toolsThing = thing as LusorToolsId;
      const stored = LusorCloudConfigValue.at(self, toolsThing);
      const secrets = self.get(Secrets, {});

      const callOptions = (ctx: Ctx<PiRoamPrincipal>): LusorCallOptions => {
        const runtime = buildRuntime(thing, stored.value.value, secrets, ctx);
        return {
          signal: ctx.abortSignal,
          runtime,
          onTaskUpdate: (patch) => {
            liveTracker.update(
              admitted.session,
              thing,
              patch.liveViewUrl !== undefined && patch.liveViewUrl !== null
                ? {
                    ...patch,
                    liveViewApiUrl: patch.liveViewApiUrl !== undefined ? patch.liveViewApiUrl : runtime.apiBaseUrl,
                  }
                : patch,
            );
          },
          onScreenshot: (shot) => {
            liveTracker.recordScreenshot(admitted.session, thing, shot);
          },
          getTrackedTask: () => liveTracker.get(admitted.session, thing),
        };
      };

      return {
        devices: (args, ctx) => service.devices(args, callOptions(ctx)),
        interact: (args, ctx) => service.interact(args, callOptions(ctx)),
        agent: (args, ctx) => service.agent(args, callOptions(ctx)),
        scrape: (args, ctx) => service.scrape(args, callOptions(ctx)),
        crawl: (args, ctx) => service.crawl(args, callOptions(ctx)),
        map: (args, ctx) => service.map(args, callOptions(ctx)),
        search: (args, ctx) => service.search(args, callOptions(ctx)),
        account: (args, ctx) => service.account(args, callOptions(ctx)),
      };
    },
    { admit: admitLusorWorker },
  );

  host.serve(
    LusorLiveView,
    ({ session }, _principal, admitted, self) => {
      const toolsThing = admitted.thing as LusorToolsId;
      const stored = LusorCloudConfigValue.at(self, toolsThing);
      const secrets = self.get(Secrets, {});
      const instanceAbort = new AbortController();
      let selectionAbort = new AbortController();
      const rotateSelectionAbort = (): void => {
        selectionAbort.abort();
        selectionAbort = new AbortController();
      };
      const revision = self.writable(0);
      let rev = 0;

      let devices: LiveDevice[] = [];
      let localDevices = new Map<string, LocalStreamDevice>();
      let cloudError: string | null = null;
      let localError: string | null = null;
      let selectedDeviceId: string | null = null;
      let selectedRoute: LiveDevice["route"] | null = null;
      let streamStatus: LiveViewState["streamStatus"] = "idle";
      let streamError: string | null = null;
      let latestFrame: LiveFrameRecord | null = null;
      let activeStream: LocalStreamHandle | null = null;
      let streamInstanceSeq = 0;
      let activeStreamInstanceId = 0;
      let activeCloudStreamUrl: string | null = null;
      let activeCloudStreamApiUrl: string | null = null;
      let activeWatchDeviceId: string | null = null;
      let activeWatchApiUrl: string | null = null;
      let activeWatchConfigKey: string | null = null;
      let watchSettledKey: string | null = null;
      let activeCloudConfigKey: string | null = null;
      let userStoppedTaskId: string | null = null;
      let userStoppedDeviceId: string | null = null;
      let lastAppliedScreenshotSeq = 0;
      let streamEpoch = 0;
      let frameSeq = 0;
      let geometrySeq = 0;
      const cachedSizes = new Map<string, Size2D>();
      const cloudWorkspaces = new Map<string, CloudWorkspaceRecord>();
      const cloudGeometries = new Map<string, CloudGeometryRecord>();
      const liveViewDeviceIds = new Map<string, string>();
      let liveCtx: Context = BACKGROUND_CONTEXT;

      const setCloudGeometry = (
        deviceId: string,
        epoch: number,
        nextGeometry: CloudDisplayGeometry | null,
      ): void => {
        const updated = applyCloudGeometryUpdate({
          existing: cloudGeometries.get(deviceId),
          epoch,
          nextGeometry,
          nextSeq: () => {
            geometrySeq += 1;
            return geometrySeq;
          },
        });
        if (updated === null) {
          cloudGeometries.delete(deviceId);
        } else {
          cloudGeometries.set(deviceId, updated);
        }
      };

      const updateCloudFramePairing = (
        deviceId: string,
        epoch: number,
        nextFrameSeq: number,
        pairedGeometrySeq: number | null,
      ): void => {
        const updated = recordCloudFramePairing({
          existing: cloudGeometries.get(deviceId),
          epoch,
          frameSeq: nextFrameSeq,
          pairedGeometrySeq,
        });
        if (updated !== undefined) {
          cloudGeometries.set(deviceId, updated);
        }
      };

      const cloudConfigKey = (
        saved: StoredCloudConfig,
        runtime: { readonly hasCloudApiKey: boolean; readonly apiBaseUrl: string | null },
      ): string =>
        buildCloudConfigKey({
          saved,
          cloudShellRevision: shellEnv.cloudRevision(),
          hasCloudApiKey: runtime.hasCloudApiKey,
          apiBaseUrl: runtime.apiBaseUrl,
        });

      const reconcileCloudConfig = (configKey: string) => {
        if (activeCloudConfigKey !== null && activeCloudConfigKey !== configKey) {
          rotateSelectionAbort();
          cloudWorkspaces.clear();
          cloudGeometries.clear();
          watchSettledKey = null;
          if (activeWatchDeviceId !== null) {
            activeStreamInstanceId = 0;
            activeWatchDeviceId = null;
            activeWatchApiUrl = null;
            activeWatchConfigKey = null;
            const previous = activeStream;
            activeStream = null;
            if (previous) void previous.stop();
            streamStatus = "idle";
            streamError = null;
          }
        }
        activeCloudConfigKey = configKey;
      };

      const bump = () => {
        if (instanceAbort.signal.aborted) return;
        rev += 1;
        revision.set(rev);
      };

      const requireControl = () => {
        if (!admitted.canControl) {
          throw forbidden("lusor: edit or use permission is required to control phones.");
        }
      };

      const stopActiveStream = async () => {
        activeStreamInstanceId = 0;
        const current = activeStream;
        activeStream = null;
        if (current) {
          await current.stop();
        }
      };

      const syncCloudLiveView = (ctx: Context) => {
        if (instanceAbort.signal.aborted) return;
        const saved = stored.value.value;
        const runtime = buildRuntime(admitted.thing, saved, secrets, ctx);
        const configKey = cloudConfigKey(saved, runtime);
        reconcileCloudConfig(configKey);

        const tracked = liveTracker.get(session, admitted.thing);
        const active = isLiveTaskActive(tracked);
        const safeUrl = active ? validateLiveViewUrl(tracked?.liveViewUrl) : null;

        const shot = liveTracker.getScreenshot(
          session,
          admitted.thing,
          selectedRoute === "cloud" ? selectedDeviceId : null,
        );
        if (shot !== null && shot.seq > lastAppliedScreenshotSeq) {
          const shotBinding = resolveCloudFrameDeviceBinding({
            selectedDeviceId,
            selectedRoute,
            confirmedDeviceId: shot.deviceId,
          });
          if (shotBinding.kind === "accept") {
            if (shotBinding.bindSelection) {
              rotateSelectionAbort();
              selectedDeviceId = shotBinding.deviceId;
              selectedRoute = "cloud";
            }
            lastAppliedScreenshotSeq = shot.seq;
            frameSeq += 1;
            updateCloudFramePairing(shotBinding.deviceId, streamEpoch, frameSeq, null);
            latestFrame = {
              seq: frameSeq,
              epoch: streamEpoch,
              deviceId: shotBinding.deviceId,
              mime: shot.mime,
              width: shot.width,
              height: shot.height,
              bytes: shot.bytes,
              byteLength: shot.byteLength,
              updatedAt: shot.updatedAt,
            };
            if (streamStatus === "error") {
              streamStatus = "idle";
              streamError = null;
            }
          }
        }

        if (selectedRoute !== null && selectedRoute !== "cloud") {
          bump();
          return;
        }

        const taskEligible =
          active &&
          safeUrl !== null &&
          tracked !== null &&
          (userStoppedTaskId === null || userStoppedTaskId !== tracked.taskId);
        const resolvedTaskDeviceId =
          taskEligible && tracked !== null && safeUrl !== null
            ? (tracked.deviceId ?? liveViewDeviceIds.get(safeUrl) ?? null)
            : null;
        if (taskEligible && selectedDeviceId === null && selectedRoute === null && resolvedTaskDeviceId !== null) {
          rotateSelectionAbort();
          selectedDeviceId = resolvedTaskDeviceId;
          selectedRoute = "cloud";
        }
        const taskMatchesSelection =
          taskEligible &&
          (selectedDeviceId === null || resolvedTaskDeviceId === null || resolvedTaskDeviceId === selectedDeviceId);

        if (taskMatchesSelection && tracked !== null && safeUrl !== null) {
          const bootstrap = resolveCloudLiveViewBootstrap({
            liveViewApiUrl: tracked.liveViewApiUrl,
            currentApiBaseUrl: runtime.apiBaseUrl,
            canControl: admitted.canControl,
            hasCloudApiKey: runtime.hasCloudApiKey,
          });
          if (bootstrap.kind === "refuse") {
            if (activeStream !== null || activeCloudStreamUrl !== null || activeWatchDeviceId !== null) {
              activeStreamInstanceId = 0;
              const previous = activeStream;
              activeStream = null;
              if (previous) void previous.stop();
            }
            activeCloudStreamUrl = null;
            activeCloudStreamApiUrl = null;
            activeWatchDeviceId = null;
            activeWatchApiUrl = null;
            activeWatchConfigKey = null;
            cloudWorkspaces.clear();
            cloudGeometries.clear();
            streamStatus = "idle";
            streamError = null;
            bump();
            return;
          }

          if (activeCloudStreamUrl === safeUrl && activeCloudStreamApiUrl === bootstrap.apiUrl && activeStream !== null) {
            bump();
            return;
          }

          const targetEpoch = streamEpoch;
          const targetUrl = safeUrl;
          const targetApiUrl = bootstrap.apiUrl;
          const targetTaskId = tracked.taskId;
          const targetConfigKey = configKey;
          const expectedDeviceId = selectedRoute === "cloud" ? selectedDeviceId : null;
          const instanceId = ++streamInstanceSeq;
          activeStreamInstanceId = instanceId;
          activeWatchDeviceId = null;
          activeWatchApiUrl = null;
          activeWatchConfigKey = null;
          watchSettledKey = null;
          cloudWorkspaces.clear();
          cloudGeometries.clear();

          const isCurrentTaskStream = (): boolean =>
            activeStreamInstanceId === instanceId &&
            targetEpoch === streamEpoch &&
            activeCloudStreamUrl === targetUrl &&
            activeCloudStreamApiUrl === targetApiUrl &&
            !instanceAbort.signal.aborted;
          const isCloudTaskStillActive = (): boolean => {
            if (!isCurrentTaskStream()) {
              return false;
            }
            const currentTracked = liveTracker.get(session, admitted.thing);
            if (currentTracked === null || currentTracked.taskId !== targetTaskId) return false;
            if (userStoppedTaskId !== null && userStoppedTaskId === currentTracked.taskId) return false;
            return isLiveTaskActive(currentTracked);
          };
          activeCloudStreamUrl = targetUrl;
          activeCloudStreamApiUrl = targetApiUrl;
          streamStatus = "connecting";
          streamError = null;
          const previous = activeStream;
          activeStream = null;
          if (previous) {
            void previous.stop();
          }

          const viewerToken = extractLiveViewToken(targetUrl);
          let confirmedMetaDeviceId: string | null = null;
          let handle!: LocalStreamHandle;
          handle = startCloudFrameStream({
            liveViewUrl: targetUrl,
            apiUrl: targetApiUrl,
            expectedDeviceId,
            isTaskActive: isCloudTaskStillActive,
            signal: instanceAbort.signal,
            env: stripCloudCredentialsFromEnv(runtime.env),
            onMeta: (meta) => {
              liveViewDeviceIds.set(targetUrl, meta.deviceId);
              if (!isCurrentTaskStream()) {
                return;
              }
              const binding = resolveCloudFrameDeviceBinding({
                selectedDeviceId,
                selectedRoute,
                confirmedDeviceId: meta.deviceId,
              });
              if (binding.kind === "drop") {
                activeStreamInstanceId = 0;
                activeCloudStreamUrl = null;
                activeCloudStreamApiUrl = null;
                if (activeStream === handle) activeStream = null;
                cloudWorkspaces.delete(meta.deviceId);
                cloudGeometries.delete(meta.deviceId);
                streamStatus = "idle";
                streamError = null;
                void handle.stop();
                if (selectedRoute === "cloud" && selectedDeviceId !== null) {
                  syncCloudLiveView(liveCtx);
                } else {
                  bump();
                }
                return;
              }
              confirmedMetaDeviceId = binding.deviceId;
              const latestSaved = stored.value.value;
              const latestRuntime = buildRuntime(admitted.thing, latestSaved, secrets, liveCtx);
              if (
                latestRuntime.apiBaseUrl === targetApiUrl &&
                cloudConfigKey(latestSaved, latestRuntime) === targetConfigKey
              ) {
                cloudWorkspaces.set(binding.deviceId, { epoch: targetEpoch, workspaceId: meta.workspaceId });
              }
              if (binding.bindSelection) {
                rotateSelectionAbort();
                selectedDeviceId = binding.deviceId;
                selectedRoute = "cloud";
              }
              bump();
            },
            onGeometry: (geometry) => {
              if (!isCurrentTaskStream() || confirmedMetaDeviceId === null || selectedDeviceId !== confirmedMetaDeviceId) {
                return;
              }
              const latestSaved = stored.value.value;
              const latestRuntime = buildRuntime(admitted.thing, latestSaved, secrets, liveCtx);
              if (
                geometry === null ||
                latestRuntime.apiBaseUrl !== targetApiUrl ||
                cloudConfigKey(latestSaved, latestRuntime) !== targetConfigKey
              ) {
                setCloudGeometry(confirmedMetaDeviceId, targetEpoch, null);
              } else {
                setCloudGeometry(confirmedMetaDeviceId, targetEpoch, geometry);
              }
              bump();
            },
            fetchFallbackScreenshot: bootstrap.allowScreenshotFallback
              ? async (sig, targetDevId) => {
                  if (!isCloudTaskStillActive()) return null;
                  const latestRuntime = buildRuntime(admitted.thing, stored.value.value, secrets, liveCtx);
                  if (!latestRuntime.hasCloudApiKey || latestRuntime.apiBaseUrl !== targetApiUrl) return null;
                  const binding = resolveCloudFrameDeviceBinding({
                    selectedDeviceId,
                    selectedRoute,
                    confirmedDeviceId: targetDevId,
                  });
                  if (binding.kind === "drop") return null;
                  const wsEntry = cloudWorkspaces.get(binding.deviceId);
                  const wsId = wsEntry !== undefined && wsEntry.epoch === targetEpoch ? wsEntry.workspaceId : undefined;
                  const result = await latestRuntime.withCloudClient((client) =>
                    client.getDeviceScreenshot(binding.deviceId, wsId, sig, undefined, 0),
                  );
                  return result.bytes;
                }
              : undefined,
            onFrame: (frame) => {
              if (!isCurrentTaskStream()) {
                return;
              }
              const binding = resolveCloudFrameDeviceBinding({
                selectedDeviceId,
                selectedRoute,
                confirmedDeviceId: frame.deviceId,
              });
              if (binding.kind === "drop") return;
              if (binding.bindSelection) {
                rotateSelectionAbort();
                selectedDeviceId = binding.deviceId;
                selectedRoute = "cloud";
              }
              const paired = pairCloudFrameGeometry({
                geometryRecord: cloudGeometries.get(binding.deviceId),
                epoch: targetEpoch,
                frameGeometry: frame.geometry,
              });
              frameSeq += 1;
              updateCloudFramePairing(binding.deviceId, targetEpoch, frameSeq, paired.geometrySeq);
              latestFrame = {
                ...frame,
                seq: frameSeq,
                epoch: targetEpoch,
                deviceId: binding.deviceId,
                geometry: paired.geometry,
                geometrySeq: paired.geometrySeq,
              };
              streamStatus = "streaming";
              streamError = null;
              bump();
            },
            onStatus: (status, error) => {
              if (!isCurrentTaskStream()) {
                return;
              }
              streamStatus = status;
              streamError =
                error === null ? null : formatRedactedStreamError(error, [viewerToken, runtime.env.LUSOR_API_KEY]);
              if (status === "idle" || status === "error") {
                if (confirmedMetaDeviceId !== null) {
                  cloudWorkspaces.delete(confirmedMetaDeviceId);
                  cloudGeometries.delete(confirmedMetaDeviceId);
                }
              }
              bump();
            },
          });
          activeStream = handle;
          void handle.done.catch((error: unknown) => {
            if (!isCurrentTaskStream()) {
              return;
            }
            activeStreamInstanceId = 0;
            activeCloudStreamUrl = null;
            activeCloudStreamApiUrl = null;
            if (activeStream === handle) activeStream = null;
            if (confirmedMetaDeviceId !== null) {
              cloudWorkspaces.delete(confirmedMetaDeviceId);
              cloudGeometries.delete(confirmedMetaDeviceId);
            }
            streamStatus = "error";
            streamError = formatRedactedStreamError(error, [viewerToken, runtime.env.LUSOR_API_KEY]);
            bump();
          });
          bump();
          return;
        }

        if (activeCloudStreamUrl !== null) {
          activeStreamInstanceId = 0;
          activeCloudStreamUrl = null;
          activeCloudStreamApiUrl = null;
          watchSettledKey = null;
          if (selectedDeviceId !== null) {
            cloudWorkspaces.delete(selectedDeviceId);
            cloudGeometries.delete(selectedDeviceId);
          }
          const previous = activeStream;
          activeStream = null;
          if (previous) void previous.stop();
          streamStatus = "idle";
          streamError = null;
        }

        const selectedDevice =
          selectedDeviceId !== null
            ? (devices.find((item) => item.id === selectedDeviceId && item.route === "cloud") ?? null)
            : null;
        const watchDecision = resolveCloudIdleWatchDecision({
          canControl: admitted.canControl,
          hasCloudApiKey: runtime.hasCloudApiKey,
          apiBaseUrl: runtime.apiBaseUrl,
          selectedRoute,
          selectedDeviceId,
          selectedDevice,
          userStoppedDeviceId,
          streamEpoch,
          watchSettledKey,
        });

        if (watchDecision.kind === "offline") {
          if (activeWatchDeviceId !== null) {
            activeStreamInstanceId = 0;
            activeWatchDeviceId = null;
            activeWatchApiUrl = null;
            activeWatchConfigKey = null;
            const previous = activeStream;
            activeStream = null;
            if (previous) void previous.stop();
          }
          if (selectedDeviceId !== null) {
            cloudWorkspaces.delete(selectedDeviceId);
            cloudGeometries.delete(selectedDeviceId);
          }
          streamStatus = "error";
          streamError = `${watchDecision.deviceName} is offline. Reconnect or resume it in Lusor Dashboard.`;
          bump();
          return;
        }

        if (watchDecision.kind === "skip") {
          if (activeWatchDeviceId !== null) {
            activeStreamInstanceId = 0;
            activeWatchDeviceId = null;
            activeWatchApiUrl = null;
            activeWatchConfigKey = null;
            cloudWorkspaces.clear();
            cloudGeometries.clear();
            const previous = activeStream;
            activeStream = null;
            if (previous) void previous.stop();
            streamStatus = "idle";
            streamError = null;
          }
          bump();
          return;
        }

        if (
          activeWatchDeviceId === watchDecision.deviceId &&
          activeWatchApiUrl === watchDecision.apiUrl &&
          activeWatchConfigKey === configKey &&
          activeStream !== null
        ) {
          bump();
          return;
        }

        const targetEpoch = streamEpoch;
        const targetDeviceId = watchDecision.deviceId;
        const targetApiUrl = watchDecision.apiUrl;
        const targetConfigKey = configKey;
        const targetWatchKey = `${targetEpoch}:${targetDeviceId}:${targetApiUrl}`;
        const instanceId = ++streamInstanceSeq;
        activeStreamInstanceId = instanceId;
        activeWatchDeviceId = targetDeviceId;
        activeWatchApiUrl = targetApiUrl;
        activeWatchConfigKey = targetConfigKey;
        cloudWorkspaces.delete(targetDeviceId);
        cloudGeometries.delete(targetDeviceId);
        streamStatus = "connecting";
        streamError = null;
        const previous = activeStream;
        activeStream = null;
        if (previous) {
          void previous.stop();
        }

        const isCurrentWatch = (): boolean =>
          activeStreamInstanceId === instanceId &&
          targetEpoch === streamEpoch &&
          activeWatchDeviceId === targetDeviceId &&
          activeWatchApiUrl === targetApiUrl &&
          activeWatchConfigKey === targetConfigKey &&
          !instanceAbort.signal.aborted;

        let handle!: LocalStreamHandle;
        const isCurrentWatchConfigValid = (): boolean => {
          if (!isCurrentWatch()) return false;
          const latestSaved = stored.value.value;
          const latestRuntime = buildRuntime(admitted.thing, latestSaved, secrets, liveCtx);
          const latestConfigKey = cloudConfigKey(latestSaved, latestRuntime);
          if (
            !latestRuntime.hasCloudApiKey ||
            latestRuntime.apiBaseUrl !== targetApiUrl ||
            latestConfigKey !== targetConfigKey
          ) {
            reconcileCloudConfig(latestConfigKey);
            void handle.stop();
            bump();
            return false;
          }
          return true;
        };

        handle = startCloudWatchFrameStream({
          deviceId: targetDeviceId,
          apiUrl: targetApiUrl,
          mintTicket: async (viewerId, sig) => {
            if (!isCurrentWatch()) {
              throw new Error("Live stream selection changed.");
            }
            const latestSaved = stored.value.value;
            const latestRuntime = buildRuntime(admitted.thing, latestSaved, secrets, liveCtx);
            const latestConfigKey = cloudConfigKey(latestSaved, latestRuntime);
            if (
              !latestRuntime.hasCloudApiKey ||
              latestRuntime.apiBaseUrl !== targetApiUrl ||
              latestConfigKey !== targetConfigKey
            ) {
              throw new Error("Lusor Cloud settings changed while opening live view.");
            }
            return await latestRuntime.withCloudClient((client) =>
              client.mintCloudWatchStreamTicket(targetDeviceId, viewerId, sig),
            );
          },
          signal: instanceAbort.signal,
          env: stripCloudCredentialsFromEnv(runtime.env),
          onMeta: (meta) => {
            if (!isCurrentWatchConfigValid() || meta.deviceId !== targetDeviceId) return;
            cloudWorkspaces.set(meta.deviceId, { epoch: targetEpoch, workspaceId: meta.workspaceId });
            bump();
          },
          onGeometry: (geometry) => {
            if (!isCurrentWatchConfigValid()) return;
            setCloudGeometry(targetDeviceId, targetEpoch, geometry);
            bump();
          },
          onFrame: (frame) => {
            if (!isCurrentWatchConfigValid() || frame.deviceId !== targetDeviceId) return;
            const paired = pairCloudFrameGeometry({
              geometryRecord: cloudGeometries.get(targetDeviceId),
              epoch: targetEpoch,
              frameGeometry: frame.geometry,
            });
            frameSeq += 1;
            updateCloudFramePairing(targetDeviceId, targetEpoch, frameSeq, paired.geometrySeq);
            latestFrame = {
              ...frame,
              seq: frameSeq,
              epoch: targetEpoch,
              deviceId: targetDeviceId,
              geometry: paired.geometry,
              geometrySeq: paired.geometrySeq,
            };
            streamStatus = "streaming";
            streamError = null;
            bump();
          },
          onStatus: (status, error) => {
            if (!isCurrentWatch()) return;
            streamStatus = status;
            streamError = error === null ? null : formatRedactedStreamError(error, [runtime.env.LUSOR_API_KEY]);
            if (status === "idle" || status === "error") {
              cloudWorkspaces.delete(targetDeviceId);
              cloudGeometries.delete(targetDeviceId);
              watchSettledKey = targetWatchKey;
              activeStreamInstanceId = 0;
              activeStream = null;
              activeWatchDeviceId = null;
              activeWatchApiUrl = null;
              activeWatchConfigKey = null;
            }
            bump();
          },
        });
        activeStream = handle;
        void handle.done.then(
          () => {
            if (!isCurrentWatch()) return;
            cloudWorkspaces.delete(targetDeviceId);
            cloudGeometries.delete(targetDeviceId);
            watchSettledKey = targetWatchKey;
            activeStreamInstanceId = 0;
            if (activeStream === handle) activeStream = null;
            activeWatchDeviceId = null;
            activeWatchApiUrl = null;
            activeWatchConfigKey = null;
            if (streamStatus === "connecting" || streamStatus === "streaming") {
              streamStatus = "idle";
            }
            bump();
          },
          (error: unknown) => {
            if (!isCurrentWatch()) return;
            cloudWorkspaces.delete(targetDeviceId);
            cloudGeometries.delete(targetDeviceId);
            watchSettledKey = targetWatchKey;
            activeStreamInstanceId = 0;
            if (activeStream === handle) activeStream = null;
            activeWatchDeviceId = null;
            activeWatchApiUrl = null;
            activeWatchConfigKey = null;
            streamStatus = "error";
            streamError = formatCloudControlError(error, [runtime.env.LUSOR_API_KEY]);
            bump();
          },
        );
        bump();
      };

      const readCloudControlState = (ctx: Context): CloudControlStateSnapshot => {
        const saved = stored.value.value;
        const runtime = buildRuntime(admitted.thing, saved, secrets, ctx);
        const configKey = cloudConfigKey(saved, runtime);
        const configMatches = activeCloudConfigKey === null || activeCloudConfigKey === configKey;
        const selectedDevice =
          selectedDeviceId !== null
            ? (devices.find((item) => item.id === selectedDeviceId && item.route === "cloud") ?? null)
            : null;
        return {
          aborted: instanceAbort.signal.aborted,
          selectedDeviceId,
          selectedRoute,
          streamEpoch,
          selectedDeviceConnected: selectedDevice === null ? true : selectedDevice.connected,
          selectedDeviceName: selectedDevice?.name ?? null,
          hasCloudApiKey: runtime.hasCloudApiKey,
          apiBaseUrl: runtime.apiBaseUrl,
          configKey,
          workspace: configMatches && selectedDeviceId !== null ? cloudWorkspaces.get(selectedDeviceId) : undefined,
          geometry: configMatches && selectedDeviceId !== null ? cloudGeometries.get(selectedDeviceId) : undefined,
          latestFrame,
        };
      };

      const snapshotState = (): LiveViewState => {
        const saved = stored.value.value;
        const runtime = buildRuntime(admitted.thing, saved, secrets, liveCtx);
        const configKey = cloudConfigKey(saved, runtime);
        const configMatches = activeCloudConfigKey === null || activeCloudConfigKey === configKey;
        const selectedDevice =
          selectedDeviceId !== null ? (devices.find((item) => item.id === selectedDeviceId) ?? null) : null;
        const wsEntry = configMatches && selectedDeviceId !== null ? cloudWorkspaces.get(selectedDeviceId) : undefined;
        const geoEntry = configMatches && selectedDeviceId !== null ? cloudGeometries.get(selectedDeviceId) : undefined;
        const cloudTapReady = isCloudTapReady({
          canControl: admitted.canControl,
          selectedRoute,
          selectedDeviceId,
          selectedDeviceConnected: selectedDevice === null ? true : selectedDevice.connected,
          hasCloudApiKey: runtime.hasCloudApiKey && runtime.apiBaseUrl !== null,
          workspaceId: wsEntry !== undefined && wsEntry.epoch === streamEpoch ? wsEntry.workspaceId : undefined,
          geometryEpoch: geoEntry?.epoch,
          geometrySeq: geoEntry?.geometrySeq,
          geometry: geoEntry?.geometry,
          streamEpoch,
          frame: latestFrame,
        });
        const tracked = liveTracker.get(session, admitted.thing);
        const task = tracked
          ? {
              deviceId: tracked.deviceId,
              taskId: tracked.taskId,
              kind: tracked.kind,
              status: tracked.status,
              liveViewUrl: validateLiveViewUrl(tracked.liveViewUrl),
              finished: tracked.finished,
              updatedAt: tracked.updatedAt,
            }
          : null;
        return {
          canControl: admitted.canControl,
          cloudTapReady,
          devices,
          cloudError,
          localError,
          selectedDeviceId,
          selectedRoute,
          streamEpoch,
          streamStatus,
          streamError,
          task,
          frame: latestFrame
            ? {
                seq: latestFrame.seq,
                epoch: latestFrame.epoch,
                deviceId: latestFrame.deviceId,
                mime: latestFrame.mime,
                width: latestFrame.width,
                height: latestFrame.height,
                byteLength: latestFrame.byteLength,
                updatedAt: latestFrame.updatedAt,
                geometrySeq:
                  typeof latestFrame.geometrySeq === "number" && latestFrame.geometrySeq > 0
                    ? latestFrame.geometrySeq
                    : null,
              }
            : null,
        };
      };

      const refreshDeviceList = async (ctx: Context): Promise<LiveDevice[]> => {
        const signal = combineSignals(ctx.abortSignal, instanceAbort.signal);
        const runtime = buildRuntime(admitted.thing, stored.value.value, secrets, ctx);

        const cloudPromise = runtime.hasCloudApiKey
          ? runtime
              .withCloudClient((client) => client.listDevices(signal))
              .then((list) => ({ devices: list.map(mapCloudDevice), error: null as string | null }))
              .catch((error: unknown) => ({
                devices: [] as LiveDevice[],
                error: error instanceof Error ? error.message : String(error),
              }))
          : Promise.resolve({ devices: [] as LiveDevice[], error: null as string | null });

        const localPromise = discoverLocalStreamDevices({ env: runtime.env, signal });
        const [cloudResult, localResult] = await Promise.all([cloudPromise, localPromise]);

        if (signal.aborted) return devices;

        const nextLocalMap = new Map<string, LocalStreamDevice>();
        for (const item of localResult.devices) {
          nextLocalMap.set(item.id, item);
        }
        localDevices = nextLocalMap;
        devices = [...cloudResult.devices, ...localResult.devices.map(mapLocalDevice)];
        cloudError = cloudResult.error;
        localError = localResult.error;
        syncCloudLiveView(ctx);
        return devices;
      };

      self.onLive(async (ctx) => {
        liveCtx = ctx;
        const unsubscribeTracker = liveTracker.subscribe(session, admitted.thing, () => syncCloudLiveView(liveCtx));
        const unsubscribeShell = shellEnv.subscribe(() => syncCloudLiveView(liveCtx));
        syncCloudLiveView(ctx);
        void refreshDeviceList(ctx).catch(() => {});
        try {
          await untilAborted(ctx);
        } finally {
          instanceAbort.abort();
          selectionAbort.abort();
          activeStreamInstanceId = 0;
          activeCloudStreamUrl = null;
          activeCloudStreamApiUrl = null;
          activeWatchDeviceId = null;
          activeWatchApiUrl = null;
          activeWatchConfigKey = null;
          watchSettledKey = null;
          unsubscribeTracker();
          unsubscribeShell();
          await stopActiveStream();
          latestFrame = null;
          liveTracker.clearScreenshots(session, admitted.thing);
          cachedSizes.clear();
          cloudWorkspaces.clear();
          cloudGeometries.clear();
          liveViewDeviceIds.clear();
        }
      });

      const live = self.derive([revision, stored.value], () => snapshotState());

      return {
        live,

        refreshDevices: async (_args, ctx) => refreshDeviceList(ctx),

        readFrame: async ({ seq, epoch }) => {
          return selectBoundLiveFrame(
            latestFrame,
            { selectedDeviceId, streamEpoch },
            { seq, epoch },
            MAX_LIVE_FRAME_BYTES,
          );
        },

        startStream: async ({ deviceId }, ctx) => {
          requireControl();
          const epoch = ++streamEpoch;
          rotateSelectionAbort();
          latestFrame = null;
          activeCloudStreamUrl = null;
          activeCloudStreamApiUrl = null;
          activeWatchDeviceId = null;
          activeWatchApiUrl = null;
          activeWatchConfigKey = null;
          watchSettledKey = null;
          userStoppedTaskId = null;
          userStoppedDeviceId = null;
          cloudWorkspaces.clear();
          cloudGeometries.clear();
          await stopActiveStream();
          if (epoch !== streamEpoch || instanceAbort.signal.aborted) return snapshotState();

          let target = devices.find((item) => item.id === deviceId);
          if (!target) {
            await refreshDeviceList(ctx);
            if (epoch !== streamEpoch || instanceAbort.signal.aborted) return snapshotState();
            target = devices.find((item) => item.id === deviceId);
          }
          if (!target) {
            throw invalid("args", `Phone "${deviceId}" was not found.`);
          }

          selectedDeviceId = target.id;
          selectedRoute = target.route;
          latestFrame = null;
          streamError = null;

          if (target.route === "cloud") {
            streamStatus = "idle";
            lastAppliedScreenshotSeq = 0;
            syncCloudLiveView(ctx);
            return snapshotState();
          }

          const localTarget = localDevices.get(target.id);
          if (!localTarget) {
            throw invalid("args", `Local phone "${deviceId}" is no longer available.`);
          }
          if (!localTarget.connected) {
            streamStatus = "error";
            streamError = localPhoneNotReady(localTarget);
            bump();
            return snapshotState();
          }

          streamStatus = "connecting";
          bump();

          const runtime = buildRuntime(admitted.thing, stored.value.value, secrets, ctx);
          const instanceId = ++streamInstanceSeq;
          activeStreamInstanceId = instanceId;
          const handle = startLocalFrameStream(localTarget, {
            signal: instanceAbort.signal,
            env: runtime.env,
            onFrame: (frame) => {
              if (activeStreamInstanceId !== instanceId || epoch !== streamEpoch || instanceAbort.signal.aborted) return;
              frameSeq += 1;
              latestFrame = { ...frame, seq: frameSeq, epoch, deviceId: localTarget.id };
              streamStatus = "streaming";
              streamError = null;
              bump();
            },
            onStatus: (status, error) => {
              if (activeStreamInstanceId !== instanceId || epoch !== streamEpoch || instanceAbort.signal.aborted) return;
              streamStatus = status;
              streamError = error;
              bump();
            },
          });
          activeStream = handle;
          void handle.done.catch((error: unknown) => {
            if (activeStreamInstanceId !== instanceId || epoch !== streamEpoch || instanceAbort.signal.aborted) return;
            activeStreamInstanceId = 0;
            if (activeStream === handle) activeStream = null;
            streamStatus = "error";
            streamError = formatRedactedStreamError(error, [runtime.env.LUSOR_API_KEY]);
            bump();
          });

          if (localTarget.route === "adb" || localTarget.route === "wda") {
            void queryLocalScreenSize(localTarget, { env: runtime.env, signal: instanceAbort.signal })
              .then((size) => {
                if (size && !instanceAbort.signal.aborted) {
                  cachedSizes.set(localTarget.id, size);
                }
              })
              .catch(() => {});
          }

          return snapshotState();
        },

        stopStream: async () => {
          requireControl();
          const epoch = ++streamEpoch;
          rotateSelectionAbort();
          const tracked = liveTracker.get(session, admitted.thing);
          userStoppedTaskId = isLiveTaskActive(tracked) ? (tracked?.taskId ?? null) : null;
          userStoppedDeviceId = selectedRoute === "cloud" ? selectedDeviceId : null;
          selectedDeviceId = null;
          selectedRoute = null;
          latestFrame = null;
          activeCloudStreamUrl = null;
          activeCloudStreamApiUrl = null;
          activeWatchDeviceId = null;
          activeWatchApiUrl = null;
          activeWatchConfigKey = null;
          watchSettledKey = null;
          cloudWorkspaces.clear();
          cloudGeometries.clear();
          streamStatus = "idle";
          streamError = null;
          bump();
          await stopActiveStream();
          if (epoch !== streamEpoch || instanceAbort.signal.aborted) return snapshotState();
          return snapshotState();
        },

        refreshScreenshot: async ({ deviceId }, ctx) => {
          requireControl();
          let target = devices.find((item) => item.id === deviceId);
          if (!target) {
            await refreshDeviceList(ctx);
            if (instanceAbort.signal.aborted) return snapshotState();
            target = devices.find((item) => item.id === deviceId);
          }
          if (!target) {
            throw invalid("args", `Phone "${deviceId}" was not found.`);
          }
          if (target.route !== "cloud") {
            throw invalid("args", "Refresh screen is for Lusor Cloud phones. Local phones stream live automatically.");
          }

          const saved = stored.value.value;
          const runtime = buildRuntime(admitted.thing, saved, secrets, ctx);
          reconcileCloudConfig(cloudConfigKey(saved, runtime));
          if (!runtime.hasCloudApiKey) {
            throw invalid("args", "Configure a Lusor API key in Settings -> Lusor to capture a Cloud phone screenshot.");
          }

          if (selectedDeviceId !== target.id || selectedRoute !== "cloud") {
            const nextEpoch = ++streamEpoch;
            rotateSelectionAbort();
            selectedDeviceId = target.id;
            selectedRoute = "cloud";
            latestFrame = null;
            activeCloudStreamUrl = null;
            activeCloudStreamApiUrl = null;
            activeWatchDeviceId = null;
            activeWatchApiUrl = null;
            activeWatchConfigKey = null;
            watchSettledKey = null;
            userStoppedTaskId = null;
            userStoppedDeviceId = null;
            cloudWorkspaces.clear();
            cloudGeometries.clear();
            streamStatus = "idle";
            streamError = null;
            await stopActiveStream();
            if (nextEpoch !== streamEpoch || instanceAbort.signal.aborted) return snapshotState();
          }

          const requestEpoch = streamEpoch;
          const signal = combineSignals(ctx.abortSignal, instanceAbort.signal);
          let frame: LiveFrameRecord;
          try {
            frame = await captureBoundCloudScreenshot({
              canControl: admitted.canControl,
              deviceId: target.id,
              epoch: requestEpoch,
              nextSeq: () => {
                frameSeq += 1;
                return frameSeq;
              },
              fetchScreenshot: async () => {
                const wsEntry = cloudWorkspaces.get(target.id);
                const wsId = wsEntry !== undefined && wsEntry.epoch === requestEpoch ? wsEntry.workspaceId : undefined;
                const shot = await runtime.withCloudClient((client) =>
                  client.getDeviceScreenshot(target.id, wsId, signal),
                );
                const dims = parseImageDimensions(shot.bytes, MAX_LIVE_FRAME_BYTES);
                if (!dims) {
                  throw new LiveViewValidationError("Cloud phone screenshot returned invalid image bytes.");
                }
                return {
                  mime: dims.mime,
                  width: dims.width,
                  height: dims.height,
                  bytes: shot.bytes,
                };
              },
            });
          } catch (error) {
            if (error instanceof LiveViewPermissionError) throw forbidden(error.message);
            if (error instanceof LiveViewValidationError) throw invalid("args", error.message);
            throw new Error(formatCloudControlError(error, [runtime.env.LUSOR_API_KEY]));
          }

          if (requestEpoch !== streamEpoch || selectedDeviceId !== target.id || instanceAbort.signal.aborted) {
            return snapshotState();
          }
          updateCloudFramePairing(target.id, requestEpoch, frame.seq, null);
          latestFrame = frame;
          streamError = null;
          if (activeCloudStreamUrl === null && activeWatchDeviceId === null) {
            streamStatus = "idle";
          }
          bump();
          return snapshotState();
        },

        tap: async ({ deviceId, epoch, x, y, frameSeq: paintedFrameSeq, geometrySeq: paintedGeometrySeq }, ctx) => {
          requireControl();
          try {
            assertBoundSelection({ selectedDeviceId, streamEpoch }, { deviceId, epoch }, "tap");
          } catch (error) {
            if (error instanceof LiveViewValidationError) throw invalid("args", error.message);
            throw error;
          }
          if (selectedRoute === "cloud") {
            const saved = stored.value.value;
            const runtime = buildRuntime(admitted.thing, saved, secrets, ctx);
            reconcileCloudConfig(cloudConfigKey(saved, runtime));
            const currentSelectionSignal = selectionAbort.signal;
            const signal = combineSignals(ctx.abortSignal, instanceAbort.signal, currentSelectionSignal);
            try {
              return await runBoundCloudControl<LusorCloudClient>({
                action: "tap",
                requested: {
                  deviceId,
                  epoch,
                  frameSeq: paintedFrameSeq,
                  geometrySeq: paintedGeometrySeq,
                },
                signal,
                readState: () => readCloudControlState(ctx),
                withCloudClient: runtime.withCloudClient,
                validateBeforeClient: (ready) => {
                  if (
                    !mapCloudTapPoint(
                      x,
                      y,
                      { width: ready.frame.width, height: ready.frame.height },
                      ready.geometry,
                    )
                  ) {
                    throw new LiveViewValidationError(
                      "Tap coordinates are out of range or display geometry is unavailable.",
                    );
                  }
                },
                dispatch: async (client, ready, dispatchSignal) => {
                  const mapped = mapCloudTapPoint(
                    x,
                    y,
                    { width: ready.frame.width, height: ready.frame.height },
                    ready.geometry,
                  );
                  if (!mapped) {
                    throw new LiveViewValidationError(
                      "Tap coordinates are out of range or display geometry is unavailable.",
                    );
                  }
                  await client.tapCloudDevice(ready.workspaceId, deviceId, mapped.x, mapped.y, dispatchSignal);
                },
              });
            } catch (error) {
              if (error instanceof LiveViewValidationError) throw invalid("args", error.message);
              if (currentSelectionSignal.aborted || instanceAbort.signal.aborted) {
                throw invalid("args", "Phone selection changed before tap was sent.");
              }
              throw new Error(formatCloudControlError(error, [runtime.env.LUSOR_API_KEY]));
            }
          }
          const localTarget = localDevices.get(deviceId);
          if (!localTarget) {
            throw invalid("args", "Select a connected local Android phone or WebDriverAgent iPhone before tapping.");
          }
          if (localTarget.route === "simctl") {
            throw invalid("args", "Touch input on iOS Simulators requires connecting the Lusor WebDriverAgent runner.");
          }
          const runtime = buildRuntime(admitted.thing, stored.value.value, secrets, ctx);
          const signal = combineSignals(ctx.abortSignal, instanceAbort.signal, selectionAbort.signal);
          let deviceSize = cachedSizes.get(localTarget.id) ?? null;
          if (!deviceSize) {
            deviceSize = await queryLocalScreenSize(localTarget, { env: runtime.env, signal });
            if (deviceSize) cachedSizes.set(localTarget.id, deviceSize);
          }
          try {
            assertBoundSelection({ selectedDeviceId, streamEpoch }, { deviceId, epoch }, "tap");
          } catch (error) {
            if (error instanceof LiveViewValidationError) throw invalid("args", error.message);
            throw error;
          }
          const boundFrame =
            latestFrame !== null && latestFrame.epoch === epoch && latestFrame.deviceId === deviceId ? latestFrame : null;
          if (!deviceSize && boundFrame) {
            deviceSize = { width: boundFrame.width, height: boundFrame.height };
          }
          if (!deviceSize) {
            throw invalid("args", "Phone screen size is not ready yet.");
          }
          const frameSize = boundFrame ? { width: boundFrame.width, height: boundFrame.height } : null;
          await sendLocalTap(localTarget, x, y, {
            deviceSize,
            frameSize,
            env: runtime.env,
            signal,
          });
          return { ok: true };
        },

        key: async ({ deviceId, epoch, key }, ctx) => {
          requireControl();
          try {
            assertBoundSelection({ selectedDeviceId, streamEpoch }, { deviceId, epoch }, "key");
          } catch (error) {
            if (error instanceof LiveViewValidationError) throw invalid("args", error.message);
            throw error;
          }
          if (selectedRoute === "cloud") {
            const saved = stored.value.value;
            const runtime = buildRuntime(admitted.thing, saved, secrets, ctx);
            reconcileCloudConfig(cloudConfigKey(saved, runtime));
            const currentSelectionSignal = selectionAbort.signal;
            const signal = combineSignals(ctx.abortSignal, instanceAbort.signal, currentSelectionSignal);
            try {
              return await runBoundCloudControl<LusorCloudClient>({
                action: "key",
                requested: { deviceId, epoch },
                signal,
                readState: () => readCloudControlState(ctx),
                withCloudClient: runtime.withCloudClient,
                dispatch: async (client, ready, dispatchSignal) => {
                  await client.pressCloudDeviceKey(ready.workspaceId, deviceId, key, dispatchSignal);
                },
              });
            } catch (error) {
              if (error instanceof LiveViewValidationError) throw invalid("args", error.message);
              if (currentSelectionSignal.aborted || instanceAbort.signal.aborted) {
                throw invalid("args", "Phone selection changed before key was sent.");
              }
              throw new Error(formatCloudControlError(error, [runtime.env.LUSOR_API_KEY]));
            }
          }
          const localTarget = localDevices.get(deviceId);
          if (!localTarget) {
            throw invalid("args", "Select a connected local Android phone or WebDriverAgent iPhone first.");
          }
          if (localTarget.route === "simctl") {
            throw invalid("args", "Navigation buttons on iOS Simulators require connecting the Lusor WebDriverAgent runner.");
          }
          const runtime = buildRuntime(admitted.thing, stored.value.value, secrets, ctx);
          const signal = combineSignals(ctx.abortSignal, instanceAbort.signal, selectionAbort.signal);
          await sendLocalKey(localTarget, key, { env: runtime.env, signal });
          return { ok: true };
        },

        stopTask: async ({ taskId }, ctx) => {
          requireControl();
          const runtime = buildRuntime(admitted.thing, stored.value.value, secrets, ctx);
          const signal = combineSignals(ctx.abortSignal, instanceAbort.signal);
          try {
            return await stopTrackedLiveTask({
              tracker: liveTracker,
              session,
              thing: admitted.thing,
              taskId,
              stopRemote: (tracked) =>
                runtime.withCloudClient((client) =>
                  tracked.kind === "interact" ? client.stopInteract(taskId, signal) : client.stopSession(taskId, signal),
                ),
            });
          } catch (error) {
            if (error instanceof LiveViewValidationError) throw invalid("args", error.message);
            throw error;
          }
        },
      };
    },
    { admit: admitLiveView },
  );
});
