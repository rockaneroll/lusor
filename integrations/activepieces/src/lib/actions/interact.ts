import { lusorAuth } from '../common/auth';
import { LusorClient } from '../common/client';
import { createAction, Property } from '../common/piece-framework';

export const interactAction = createAction({
  auth: lusorAuth,
  name: 'interact',
  displayName: 'Interact With Phone',
  description:
    'Start, continue, check, or stop a multi-turn phone interaction using prompt, code, or 0-based direct actions.',
  props: {
    operation: Property.StaticDropdown({
      displayName: 'Operation',
      description: 'Interaction lifecycle action.',
      required: true,
      defaultValue: 'start',
      options: {
        options: [
          { label: 'Start Session', value: 'start' },
          { label: 'Continue Session', value: 'continue' },
          { label: 'Get Status', value: 'status' },
          { label: 'Stop Session', value: 'stop' },
        ],
      },
    }),
    taskId: Property.ShortText({
      displayName: 'Task ID',
      description: 'Required for continue, status, and stop operations.',
      required: false,
    }),
    url: Property.ShortText({
      displayName: 'URL or App Address',
      description: 'Optional starting app:// address or URL for start.',
      required: false,
    }),
    app: Property.ShortText({
      displayName: 'App',
      description: 'Optional app name, package ID, or bundle ID.',
      required: false,
    }),
    prompt: Property.LongText({
      displayName: 'Prompt',
      description: 'Natural-language instruction for this turn.',
      required: false,
    }),
    code: Property.LongText({
      displayName: 'Code',
      description: 'JavaScript phone.* script for this turn.',
      required: false,
    }),
    direct: Property.Json({
      displayName: 'Direct Actions',
      description:
        'Single direct action object or array using 0-based refs ({ref, seq}), 0-based selectors ({text|desc|res, index}), or coordinates ({x, y}).',
      required: false,
    }),
    read: Property.StaticDropdown({
      displayName: 'Read Mode',
      description: 'How Lusor reads the screen for this turn.',
      required: false,
      options: {
        options: [
          { label: 'Hybrid (default)', value: 'hybrid' },
          { label: 'Tree', value: 'tree' },
          { label: 'Screen (beta)', value: 'screen' },
        ],
      },
    }),
    formats: Property.Json({
      displayName: 'Formats',
      description: 'Optional output formats array.',
      required: false,
    }),
    freshLaunch: Property.Checkbox({
      displayName: 'Fresh Launch',
      description: 'Restart the app on start.',
      required: false,
    }),
    haltOnInterruption: Property.Checkbox({
      displayName: 'Halt on Interruption',
      description: 'Stop if an unexpected dialog or interruption appears.',
      required: false,
    }),
    device: Property.ShortText({
      displayName: 'Device ID',
      description: 'Target phone ID for start.',
      required: false,
    }),
    workspaceId: Property.ShortText({
      displayName: 'Workspace ID',
      description: 'Optional workspace ID override.',
      required: false,
    }),
    wait: Property.Checkbox({
      displayName: 'Wait for Completion',
      description: 'Poll until the turn reaches a terminal status.',
      required: false,
      defaultValue: true,
    }),
    timeoutSeconds: Property.Number({
      displayName: 'Timeout Seconds',
      description: 'Maximum seconds to wait for completion (default 180, max 900).',
      required: false,
    }),
    baseUrl: Property.ShortText({
      displayName: 'Base URL',
      description: 'Optional Lusor API base URL. Defaults to https://api.lusor.ai.',
      required: false,
    }),
  },
  async run(context) {
    const props = context.propsValue;
    const client = new LusorClient({
      apiKey: context.auth,
      baseUrl: props.baseUrl,
    });

    if (props.operation === 'status') {
      if (!props.taskId) {
        throw new Error('taskId is required for interact status.');
      }
      return client.interactStatus(props.taskId, props.workspaceId);
    }

    if (props.operation === 'stop') {
      if (!props.taskId) {
        throw new Error('taskId is required for interact stop.');
      }
      return client.interactStop(props.taskId);
    }

    const payload: Record<string, unknown> = {};
    if (props.prompt) payload.prompt = props.prompt;
    if (props.code) payload.code = props.code;
    if (props.direct !== undefined) payload.direct = props.direct;
    if (props.read) payload.read = props.read;
    if (props.formats !== undefined) payload.formats = props.formats;
    if (props.haltOnInterruption !== undefined) {
      payload.haltOnInterruption = props.haltOnInterruption;
    }
    if (props.workspaceId) payload.workspaceId = props.workspaceId;

    if (props.operation === 'continue') {
      if (!props.taskId) {
        throw new Error('taskId is required for interact continue.');
      }
      return client.interactContinue(props.taskId, payload, {
        wait: props.wait ?? true,
        timeoutSeconds: props.timeoutSeconds,
        workspaceId: props.workspaceId,
      });
    }

    if (props.url) payload.url = props.url;
    if (props.app) payload.app = props.app;
    if (props.freshLaunch !== undefined) payload.freshLaunch = props.freshLaunch;
    if (props.device) payload.device = props.device;

    return client.interactStart(payload, {
      wait: props.wait ?? true,
      timeoutSeconds: props.timeoutSeconds,
      workspaceId: props.workspaceId,
    });
  },
});
