import type { INodeProperties } from 'n8n-workflow';

export const resourceProperty: INodeProperties = {
	displayName: 'Resource',
	name: 'resource',
	type: 'options',
	noDataExpression: true,
	options: [
		{
			name: 'Agent',
			value: 'agent',
		},
		{
			name: 'Crawl',
			value: 'crawl',
		},
		{
			name: 'Device',
			value: 'device',
		},
		{
			name: 'Interact',
			value: 'interact',
		},
		{
			name: 'Map',
			value: 'map',
		},
		{
			name: 'Scrape',
			value: 'scrape',
		},
		{
			name: 'Search',
			value: 'search',
		},
	],
	default: 'scrape',
};

export const operationProperties: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: {
			show: {
				resource: ['agent'],
			},
		},
		options: [
			{
				name: 'Get Status',
				value: 'getStatus',
				description: 'Get the current status and result of an agent task',
				action: 'Get agent task status',
			},
			{
				name: 'Run',
				value: 'run',
				description: 'Run an autonomous task on a real iPhone or Android device',
				action: 'Run an agent task',
			},
			{
				name: 'Stop',
				value: 'stop',
				description: 'Stop a running agent task',
				action: 'Stop an agent task',
			},
		],
		default: 'run',
	},
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: {
			show: {
				resource: ['crawl'],
			},
		},
		options: [
			{
				name: 'Crawl App',
				value: 'crawl',
				description: 'Walk and extract multiple screens from a mobile app',
				action: 'Crawl an app',
			},
			{
				name: 'Get Errors',
				value: 'getErrors',
				description: 'Get per-page errors reported during a crawl',
				action: 'Get crawl errors',
			},
			{
				name: 'Get Status',
				value: 'getStatus',
				description: 'Get the current status and pages of a crawl task',
				action: 'Get crawl status',
			},
		],
		default: 'crawl',
	},
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: {
			show: {
				resource: ['device'],
			},
		},
		options: [
			{
				name: 'Get',
				value: 'get',
				description: 'Get a single phone by device ID from the workspace',
				action: 'Get a device',
			},
			{
				name: 'List',
				value: 'list',
				description: 'List phones available in the workspace',
				action: 'List devices',
			},
		],
		default: 'list',
	},
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: {
			show: {
				resource: ['interact'],
			},
		},
		options: [
			{
				name: 'Continue Turn',
				value: 'continue',
				description: 'Send a follow-up prompt, code script, or direct action on an active task',
				action: 'Continue an interact turn',
			},
			{
				name: 'Get State',
				value: 'getState',
				description: 'Get the current status, output, and screen state of an interact task',
				action: 'Get interact state',
			},
			{
				name: 'Start Turn',
				value: 'start',
				description: 'Start a new interactive turn using prompt, code, or 0-based direct actions',
				action: 'Start an interact turn',
			},
			{
				name: 'Stop',
				value: 'stop',
				description: 'Stop an active interactive session',
				action: 'Stop an interact session',
			},
		],
		default: 'start',
	},
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: {
			show: {
				resource: ['map'],
			},
		},
		options: [
			{
				name: 'Map App Screens',
				value: 'map',
				description: 'List known screen addresses for an app without touching a phone',
				action: 'Map app screens',
			},
		],
		default: 'map',
	},
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: {
			show: {
				resource: ['scrape'],
			},
		},
		options: [
			{
				name: 'Get Status',
				value: 'getStatus',
				description: 'Get the current status and document of a scrape task',
				action: 'Get scrape status',
			},
			{
				name: 'Scrape Page',
				value: 'scrape',
				description: 'Open an app screen or mobile URL and extract structured content',
				action: 'Scrape a mobile screen',
			},
		],
		default: 'scrape',
	},
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: {
			show: {
				resource: ['search'],
			},
		},
		options: [
			{
				name: 'Get Status',
				value: 'getStatus',
				description: 'Get the current status and videos of a search task',
				action: 'Get search status',
			},
			{
				name: 'Search Videos',
				value: 'search',
				description: 'Search TikTok, Instagram, or YouTube inside the real mobile app',
				action: 'Search app videos',
			},
		],
		default: 'search',
	},
];

export const fieldProperties: INodeProperties[] = [
	{
		displayName: 'Task ID',
		name: 'taskId',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'task_12345',
		description: 'The Lusor task or session ID returned when the run started',
		displayOptions: {
			show: {
				resource: ['scrape', 'search', 'crawl', 'interact', 'agent'],
				operation: ['getStatus', 'getErrors', 'getState', 'continue', 'stop'],
			},
		},
	},
	{
		displayName: 'URL',
		name: 'url',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'app://settings/general/about',
		description:
			'Mobile app address (app://app/path, app://clipboard, app://notifications) or HTTPS URL on Android',
		displayOptions: {
			show: {
				resource: ['scrape'],
				operation: ['scrape'],
			},
		},
	},
	{
		displayName: 'Formats',
		name: 'formats',
		type: 'multiOptions',
		options: [
			{
				name: 'JSON (Schema)',
				value: 'json',
			},
			{
				name: 'Markdown',
				value: 'markdown',
			},
			{
				name: 'Screenshot',
				value: 'screenshot',
			},
			{
				name: 'Screenshot (Full Page)',
				value: 'screenshotFullPage',
			},
			{
				name: 'Video',
				value: 'video',
			},
		],
		default: ['markdown'],
		description: 'Output formats to extract from the screen',
		displayOptions: {
			show: {
				resource: ['scrape'],
				operation: ['scrape'],
			},
		},
	},
	{
		displayName: 'JSON Schema',
		name: 'jsonSchema',
		type: 'json',
		default: '{}',
		description:
			'JSON Schema for structured extraction when JSON format is selected (omit for app://clipboard or app://notifications)',
		displayOptions: {
			show: {
				resource: ['scrape'],
				operation: ['scrape'],
				formats: ['json'],
			},
		},
	},
	{
		displayName: 'JSON Extraction Prompt',
		name: 'jsonPrompt',
		type: 'string',
		default: '',
		description: 'Optional instruction guiding JSON schema extraction',
		displayOptions: {
			show: {
				resource: ['scrape'],
				operation: ['scrape'],
				formats: ['json'],
			},
		},
	},
	{
		displayName: 'Wait for Completion',
		name: 'waitForCompletion',
		type: 'boolean',
		default: true,
		description: 'Whether to poll until the task finishes and return the full result',
		displayOptions: {
			show: {
				resource: ['scrape', 'search', 'crawl', 'agent'],
				operation: ['scrape', 'search', 'crawl', 'run'],
			},
		},
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: {
			show: {
				resource: ['scrape'],
				operation: ['scrape'],
			},
		},
		options: [
			{
				displayName: 'App',
				name: 'app',
				type: 'string',
				default: '',
				placeholder: 'amazon',
				description: 'App name or package ID used to open an HTTPS URL on Android',
			},
			{
				displayName: 'Callback URL',
				name: 'callbackUrl',
				type: 'string',
				default: '',
				placeholder: 'https://example.com/webhooks/lusor',
				description:
					'Optional HTTPS URL to receive a signed run.completed or run.failed webhook when this scrape finishes',
			},
			{
				displayName: 'Capture Captions',
				name: 'captureCaptions',
				type: 'boolean',
				default: true,
				description: 'Whether to expand full video captions when scraping video format',
			},
			{
				displayName: 'Device ID',
				name: 'device',
				type: 'string',
				default: '',
				description: 'ID of the phone to run on when the workspace has multiple phones',
			},
			{
				displayName: 'Fresh Launch',
				name: 'freshLaunch',
				type: 'boolean',
				default: false,
				description: 'Whether to stop and cold-launch the app before following the path',
			},
			{
				displayName: 'Live View Expires In (Seconds)',
				name: 'expiresIn',
				type: 'number',
				typeOptions: {
					minValue: 30,
					maxValue: 21600,
				},
				default: 0,
				description: 'Shorten the live view link lifetime in seconds (0 uses server default)',
			},
			{
				displayName: 'Max Screens',
				name: 'maxScreens',
				type: 'number',
				typeOptions: {
					minValue: 1,
					maxValue: 50,
				},
				default: 10,
				description: 'Maximum number of scrolled screens to read (1 to 50)',
			},
			{
				displayName: 'Max Seconds Per Video',
				name: 'maxSecondsPerVideo',
				type: 'number',
				typeOptions: {
					minValue: 1,
					maxValue: 600,
				},
				default: 120,
				description: 'Maximum seconds to watch a video when scraping video format',
			},
			{
				displayName: 'Poll Interval (Seconds)',
				name: 'pollIntervalSeconds',
				type: 'number',
				typeOptions: {
					minValue: 1,
					maxValue: 60,
				},
				default: 2,
				description: 'Seconds between status checks while waiting for completion',
			},
			{
				displayName: 'Read Mode',
				name: 'read',
				type: 'options',
				options: [
					{
						name: 'Default (Hybrid)',
						value: '',
					},
					{
						name: 'Hybrid',
						value: 'hybrid',
					},
					{
						name: 'Screen',
						value: 'screen',
					},
				],
				default: '',
				description: 'How Lusor reads the screen during this scrape',
			},
			{
				displayName: 'Timeout (Seconds)',
				name: 'timeoutSeconds',
				type: 'number',
				typeOptions: {
					minValue: 1,
					maxValue: 3600,
				},
				default: 300,
				description: 'Maximum seconds to wait when polling for completion',
			},
			{
				displayName: 'Workspace ID',
				name: 'workspaceId',
				type: 'string',
				default: '',
				description: 'Optional workspace UUID for keys that can reach multiple workspaces',
			},
		],
	},
	{
		displayName: 'Query',
		name: 'query',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'matcha latte recipe',
		description: 'Search query to type into the mobile app (1 to 200 characters)',
		displayOptions: {
			show: {
				resource: ['search'],
				operation: ['search'],
			},
		},
	},
	{
		displayName: 'App',
		name: 'searchApp',
		type: 'options',
		required: true,
		options: [
			{
				name: 'Custom Package or Bundle ID',
				value: 'custom',
			},
			{
				name: 'Instagram',
				value: 'instagram',
			},
			{
				name: 'TikTok',
				value: 'tiktok',
			},
			{
				name: 'YouTube',
				value: 'youtube',
			},
		],
		default: 'tiktok',
		description: 'Mobile app to search for videos',
		displayOptions: {
			show: {
				resource: ['search'],
				operation: ['search'],
			},
		},
	},
	{
		displayName: 'Custom App ID',
		name: 'customSearchApp',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'com.zhiliaoapp.musically',
		description: 'Android package name or iOS bundle ID for TikTok, Instagram, or YouTube',
		displayOptions: {
			show: {
				resource: ['search'],
				operation: ['search'],
				searchApp: ['custom'],
			},
		},
	},
	{
		displayName: 'Limit',
		name: 'searchLimit',
		type: 'number',
		typeOptions: {
			minValue: 1,
		},
		default: 10,
		description: 'Maximum number of videos to watch and extract',
		displayOptions: {
			show: {
				resource: ['search'],
				operation: ['search'],
			},
		},
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: {
			show: {
				resource: ['search'],
				operation: ['search'],
			},
		},
		options: [
			{
				displayName: 'Callback URL',
				name: 'callbackUrl',
				type: 'string',
				default: '',
				placeholder: 'https://example.com/webhooks/lusor',
				description:
					'Optional HTTPS URL to receive a signed run.completed or run.failed webhook when this search finishes',
			},
			{
				displayName: 'Capture Captions',
				name: 'captureCaptions',
				type: 'boolean',
				default: true,
				description: 'Whether to tap more under each video to capture the full caption',
			},
			{
				displayName: 'Device ID',
				name: 'device',
				type: 'string',
				default: '',
				description: 'ID of the phone to run on when the workspace has multiple phones',
			},
			{
				displayName: 'Fresh Launch',
				name: 'freshLaunch',
				type: 'boolean',
				default: false,
				description: 'Whether to cold-launch the app before searching',
			},
			{
				displayName: 'Live View Expires In (Seconds)',
				name: 'expiresIn',
				type: 'number',
				typeOptions: {
					minValue: 30,
					maxValue: 21600,
				},
				default: 0,
				description: 'Shorten the live view link lifetime in seconds (0 uses server default)',
			},
			{
				displayName: 'Max Seconds Per Video',
				name: 'maxSecondsPerVideo',
				type: 'number',
				typeOptions: {
					minValue: 1,
					maxValue: 600,
				},
				default: 120,
				description: 'Maximum seconds to watch each video (1 to 600)',
			},
			{
				displayName: 'Poll Interval (Seconds)',
				name: 'pollIntervalSeconds',
				type: 'number',
				typeOptions: {
					minValue: 1,
					maxValue: 60,
				},
				default: 3,
				description: 'Seconds between status checks while waiting for completion',
			},
			{
				displayName: 'Read Mode',
				name: 'read',
				type: 'options',
				options: [
					{
						name: 'Default (Hybrid)',
						value: '',
					},
					{
						name: 'Hybrid',
						value: 'hybrid',
					},
					{
						name: 'Screen',
						value: 'screen',
					},
				],
				default: '',
				description: 'How Lusor reads the screen during this search',
			},
			{
				displayName: 'Timeout (Seconds)',
				name: 'timeoutSeconds',
				type: 'number',
				typeOptions: {
					minValue: 1,
					maxValue: 3600,
				},
				default: 600,
				description: 'Maximum seconds to wait when polling for completion',
			},
			{
				displayName: 'Workspace ID',
				name: 'workspaceId',
				type: 'string',
				default: '',
				description: 'Optional workspace UUID for keys that can reach multiple workspaces',
			},
		],
	},
	{
		displayName: 'Start URL',
		name: 'url',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'app://settings/general',
		description: 'Starting app address (app://app/path) to crawl from',
		displayOptions: {
			show: {
				resource: ['crawl'],
				operation: ['crawl'],
			},
		},
	},
	{
		displayName: 'Limit',
		name: 'crawlLimit',
		type: 'number',
		typeOptions: {
			minValue: 1,
		},
		default: 10,
		description: 'Maximum number of pages to return, including the start page',
		displayOptions: {
			show: {
				resource: ['crawl'],
				operation: ['crawl'],
			},
		},
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: {
			show: {
				resource: ['crawl'],
				operation: ['crawl'],
			},
		},
		options: [
			{
				displayName: 'Callback URL',
				name: 'callbackUrl',
				type: 'string',
				default: '',
				placeholder: 'https://example.com/webhooks/lusor',
				description:
					'Optional HTTPS URL to receive a signed run.completed or run.failed webhook when this crawl finishes',
			},
			{
				displayName: 'Capture Captions',
				name: 'captureCaptions',
				type: 'boolean',
				default: true,
				description: 'Whether to expand full captions when crawling video format',
			},
			{
				displayName: 'Continue From Handle',
				name: 'continueFrom',
				type: 'string',
				default: '',
				description: 'Row handle from stoppedAt.handle to resume an earlier crawl',
			},
			{
				displayName: 'Device ID',
				name: 'device',
				type: 'string',
				default: '',
				description: 'ID of the phone to run on when the workspace has multiple phones',
			},
			{
				displayName: 'Exclude Paths',
				name: 'excludePaths',
				type: 'string',
				default: '',
				placeholder: 'shut-down, transfer-or-reset.*',
				description: 'Comma or newline-separated regex patterns of paths to skip',
			},
			{
				displayName: 'Format',
				name: 'crawlFormat',
				type: 'options',
				options: [
					{
						name: 'Markdown',
						value: 'markdown',
					},
					{
						name: 'Video',
						value: 'video',
					},
				],
				default: 'markdown',
				description: 'Output format returned for each crawled page',
			},
			{
				displayName: 'Fresh Launch',
				name: 'freshLaunch',
				type: 'boolean',
				default: false,
				description: 'Whether to stop and cold-launch the app before crawling',
			},
			{
				displayName: 'Halt on Interruption',
				name: 'haltOnInterruption',
				type: 'boolean',
				default: false,
				description: 'Whether to stop immediately if a popup, sheet, or passcode prompt appears',
			},
			{
				displayName: 'Include Paths',
				name: 'includePaths',
				type: 'string',
				default: '',
				placeholder: '/general/.*',
				description: 'Comma or newline-separated regex patterns of paths to include',
			},
			{
				displayName: 'Live View Expires In (Seconds)',
				name: 'expiresIn',
				type: 'number',
				typeOptions: {
					minValue: 30,
					maxValue: 21600,
				},
				default: 0,
				description: 'Shorten the live view link lifetime in seconds (0 uses server default)',
			},
			{
				displayName: 'Max Discovery Depth',
				name: 'maxDiscoveryDepth',
				type: 'number',
				typeOptions: {
					minValue: 0,
					maxValue: 2,
				},
				default: 2,
				description: 'How many steps from the start page to open (0, 1, or 2)',
			},
			{
				displayName: 'Max Seconds Per Video',
				name: 'maxSecondsPerVideo',
				type: 'number',
				typeOptions: {
					minValue: 1,
					maxValue: 600,
				},
				default: 120,
				description: 'Maximum seconds to watch each video when crawling video format',
			},
			{
				displayName: 'Poll Interval (Seconds)',
				name: 'pollIntervalSeconds',
				type: 'number',
				typeOptions: {
					minValue: 1,
					maxValue: 60,
				},
				default: 5,
				description: 'Seconds between status checks while waiting for completion',
			},
			{
				displayName: 'Read Mode',
				name: 'read',
				type: 'options',
				options: [
					{
						name: 'Default (Hybrid)',
						value: '',
					},
					{
						name: 'Hybrid',
						value: 'hybrid',
					},
					{
						name: 'Screen',
						value: 'screen',
					},
				],
				default: '',
				description: 'How Lusor reads pages during this crawl',
			},
			{
				displayName: 'Resume Mode',
				name: 'resume',
				type: 'options',
				options: [
					{
						name: 'Continue',
						value: 'continue',
					},
					{
						name: 'Goto',
						value: 'goto',
					},
					{
						name: 'Start Over',
						value: 'startOver',
					},
				],
				default: 'continue',
				description: 'How to resume when Continue From Handle is provided',
			},
			{
				displayName: 'Timeout (Seconds)',
				name: 'timeoutSeconds',
				type: 'number',
				typeOptions: {
					minValue: 1,
					maxValue: 3600,
				},
				default: 900,
				description: 'Maximum seconds to wait when polling for completion',
			},
			{
				displayName: 'Workspace ID',
				name: 'workspaceId',
				type: 'string',
				default: '',
				description: 'Optional workspace UUID for keys that can reach multiple workspaces',
			},
		],
	},
	{
		displayName: 'App URL',
		name: 'url',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'app://settings',
		description: 'App address (app://app or app://app/path) to list known screens for',
		displayOptions: {
			show: {
				resource: ['map'],
				operation: ['map'],
			},
		},
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: {
			show: {
				resource: ['map'],
				operation: ['map'],
			},
		},
		options: [
			{
				displayName: 'Device ID',
				name: 'device',
				type: 'string',
				default: '',
				description: 'Optional phone ID to scope map results to its platform',
			},
			{
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				typeOptions: {
					minValue: 1,
					maxValue: 5000,
				},
				default: 50,
				description: 'Max number of results to return',
			},
			{
				displayName: 'Search',
				name: 'search',
				type: 'string',
				default: '',
				description: 'Filter links whose name or address contains these words',
			},
			{
				displayName: 'Workspace ID',
				name: 'workspaceId',
				type: 'string',
				default: '',
				description: 'Optional workspace UUID for keys that can reach multiple workspaces',
			},
		],
	},
	{
		displayName: 'Turn Mode',
		name: 'turnMode',
		type: 'options',
		noDataExpression: true,
		options: [
			{
				name: 'Code (JavaScript)',
				value: 'code',
				description: 'Run JavaScript with flat phone.* verbs and target objects',
			},
			{
				name: 'Direct Actions',
				value: 'direct',
				description: 'Run deterministic phone actions with 0-based refs, selectors, or coordinates',
			},
			{
				name: 'Prompt (Natural Language)',
				value: 'prompt',
				description: 'Send a natural-language instruction for the screen',
			},
		],
		default: 'prompt',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
			},
		},
	},
	{
		displayName: 'URL',
		name: 'interactUrl',
		type: 'string',
		default: '',
		placeholder: 'app://settings',
		description:
			'Address to open first (required for Prompt and Code; optional for Direct Actions to act on the current screen)',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start'],
			},
		},
	},
	{
		displayName: 'Prompt',
		name: 'interactPrompt',
		type: 'string',
		typeOptions: {
			rows: 4,
		},
		required: true,
		default: '',
		placeholder: 'Open Battery settings and report battery health',
		description: 'Natural-language instruction to execute on the current screen',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['prompt'],
			},
		},
	},
	{
		displayName: 'Code',
		name: 'interactCode',
		type: 'string',
		typeOptions: {
			rows: 6,
		},
		required: true,
		default: '',
		placeholder:
			'const snap = await phone.snapshot();\nawait phone.tap({ ref: "e0", seq: snap.seq });',
		description:
			'JavaScript with access to phone (phone.snapshot(), phone.screenshot(), phone.tap(target), phone.longTap(target), phone.type(target, text), phone.press(key), phone.back(), phone.home(), phone.scroll(direction), phone.swipe(...), phone.open(appOrUrl), phone.wait(target), phone.text(target), phone.visible(target), phone.count(target))',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['code'],
			},
		},
	},
	{
		displayName: 'Direct Input Mode',
		name: 'directInputMode',
		type: 'options',
		noDataExpression: true,
		options: [
			{
				name: 'Action Builder',
				value: 'builder',
				description: 'Configure a single direct action using form fields',
			},
			{
				name: 'Raw JSON (1 to 100 Actions)',
				value: 'json',
				description: 'Provide a single action object or array of direct actions as JSON',
			},
		],
		default: 'builder',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
			},
		},
	},
	{
		displayName: 'Direct Actions JSON',
		name: 'directActionsJson',
		type: 'json',
		required: true,
		default: '[{"type": "state"}]',
		description:
			'Single direct action object or array of 1 to 100 actions using 0-based refs (e0..eN), selectors ({ text | desc | res, index? }), or coordinates ({ x, y })',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['json'],
			},
		},
	},
	{
		displayName: 'Action Type',
		name: 'directActionType',
		type: 'options',
		options: [
			{ name: 'Back', value: 'back' },
			{ name: 'Clear Field', value: 'clear' },
			{ name: 'Fill Element', value: 'fill' },
			{ name: 'Home', value: 'home' },
			{ name: 'Open App', value: 'openApp' },
			{ name: 'Open URL', value: 'openUrl' },
			{ name: 'Press Key', value: 'key' },
			{ name: 'Read Screen State', value: 'state' },
			{ name: 'Recent Apps', value: 'recent' },
			{ name: 'Screenshot', value: 'screenshot' },
			{ name: 'Set Clipboard', value: 'setClipboard' },
			{ name: 'Stop App', value: 'stopApp' },
			{ name: 'Swipe', value: 'swipe' },
			{ name: 'Tap Element or Point', value: 'tap' },
			{ name: 'Type Text', value: 'type' },
			{ name: 'Wait', value: 'wait' },
		],
		default: 'state',
		description: 'Deterministic phone action to run',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
			},
		},
	},
	{
		displayName: 'Target By',
		name: 'targetMode',
		type: 'options',
		options: [
			{
				name: 'Accessibility Label (Desc)',
				value: 'desc',
			},
			{
				name: 'Coordinates (X, Y)',
				value: 'coordinates',
			},
			{
				name: 'Resource or Test ID (Res)',
				value: 'res',
			},
			{
				name: 'Snapshot Ref (e0..eN)',
				value: 'ref',
			},
			{
				name: 'Visible Text (Text)',
				value: 'text',
			},
		],
		default: 'ref',
		description: 'How to locate the element (all snapshot refs and selector match indices are 0-based)',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['tap'],
			},
		},
	},
	{
		displayName: 'Target By',
		name: 'fillTargetMode',
		type: 'options',
		options: [
			{
				name: 'Accessibility Label (Desc)',
				value: 'desc',
			},
			{
				name: 'Resource or Test ID (Res)',
				value: 'res',
			},
			{
				name: 'Snapshot Ref (e0..eN)',
				value: 'ref',
			},
			{
				name: 'Visible Text (Text)',
				value: 'text',
			},
		],
		default: 'ref',
		description: 'How to locate the input field to fill (0-based refs and match indices)',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['fill'],
			},
		},
	},
	{
		displayName: 'Snapshot Ref',
		name: 'targetRef',
		type: 'string',
		default: 'e0',
		placeholder: 'e0',
		description: 'Generational 0-based snapshot ref from a state read (e0, @e0, or s1:e0)',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['tap'],
				targetMode: ['ref'],
			},
		},
	},
	{
		displayName: 'Snapshot Ref',
		name: 'fillTargetRef',
		type: 'string',
		default: 'e0',
		placeholder: 'e0',
		description: 'Generational 0-based snapshot ref from a state read (e0, @e0, or s1:e0)',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['fill'],
				fillTargetMode: ['ref'],
			},
		},
	},
	{
		displayName: 'Snapshot Sequence (Seq)',
		name: 'targetSeq',
		type: 'number',
		typeOptions: {
			minValue: -1,
		},
		default: -1,
		description: 'Optional expected snapshot seq number (-1 omits seq check)',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['tap', 'fill'],
			},
		},
	},
	{
		displayName: 'Selector Value',
		name: 'selectorValue',
		type: 'string',
		default: '',
		placeholder: 'Search',
		description: 'Visible text, accessibility label (desc), or resource ID (res) to match',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['tap'],
				targetMode: ['text', 'desc', 'res'],
			},
		},
	},
	{
		displayName: 'Selector Value',
		name: 'fillSelectorValue',
		type: 'string',
		default: '',
		placeholder: 'Email',
		description: 'Visible text, accessibility label (desc), or resource ID (res) of the input',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['fill'],
				fillTargetMode: ['text', 'desc', 'res'],
			},
		},
	},
	{
		displayName: 'Match Index (0-Based)',
		name: 'matchIndex',
		type: 'number',
		typeOptions: {
			minValue: -1,
		},
		default: -1,
		description: 'Optional 0-based match index when multiple elements share a selector (-1 omits index)',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['tap', 'fill'],
			},
		},
	},
	{
		displayName: 'X Coordinate',
		name: 'tapX',
		type: 'number',
		typeOptions: {
			minValue: 0,
		},
		default: 0,
		description: 'Horizontal coordinate in state units',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['tap'],
				targetMode: ['coordinates'],
			},
		},
	},
	{
		displayName: 'Y Coordinate',
		name: 'tapY',
		type: 'number',
		typeOptions: {
			minValue: 0,
		},
		default: 0,
		description: 'Vertical coordinate in state units',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['tap'],
				targetMode: ['coordinates'],
			},
		},
	},
	{
		displayName: 'Text',
		name: 'actionText',
		type: 'string',
		default: '',
		description: 'Text to fill or type into the field',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['fill', 'type'],
			},
		},
	},
	{
		displayName: 'Clear Field First',
		name: 'clearField',
		type: 'boolean',
		default: true,
		description: 'Whether to clear the field before typing text',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['fill', 'type'],
			},
		},
	},
	{
		displayName: 'Start X',
		name: 'startX',
		type: 'number',
		typeOptions: { minValue: 0 },
		default: 500,
		description: 'Starting X coordinate for swipe',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['swipe'],
			},
		},
	},
	{
		displayName: 'Start Y',
		name: 'startY',
		type: 'number',
		typeOptions: { minValue: 0 },
		default: 1500,
		description: 'Starting Y coordinate for swipe',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['swipe'],
			},
		},
	},
	{
		displayName: 'End X',
		name: 'endX',
		type: 'number',
		typeOptions: { minValue: 0 },
		default: 500,
		description: 'Ending X coordinate for swipe',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['swipe'],
			},
		},
	},
	{
		displayName: 'End Y',
		name: 'endY',
		type: 'number',
		typeOptions: { minValue: 0 },
		default: 500,
		description: 'Ending Y coordinate for swipe',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['swipe'],
			},
		},
	},
	{
		displayName: 'Duration (Ms)',
		name: 'swipeDurationMs',
		type: 'number',
		typeOptions: { minValue: 1, maxValue: 60000 },
		default: 300,
		description: 'Duration of the swipe gesture in milliseconds',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['swipe'],
			},
		},
	},
	{
		displayName: 'Key',
		name: 'keyName',
		type: 'options',
		options: [
			{ name: 'ArrowDown', value: 'ArrowDown' },
			{ name: 'ArrowLeft', value: 'ArrowLeft' },
			{ name: 'ArrowRight', value: 'ArrowRight' },
			{ name: 'ArrowUp', value: 'ArrowUp' },
			{ name: 'Backspace', value: 'Backspace' },
			{ name: 'Enter', value: 'Enter' },
			{ name: 'Escape', value: 'Escape' },
			{ name: 'Search', value: 'Search' },
			{ name: 'Tab', value: 'Tab' },
		],
		default: 'Enter',
		description: 'Key to press (on iPhone, Enter and Search are supported)',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['key'],
			},
		},
	},
	{
		displayName: 'App Package or Bundle ID',
		name: 'directAppId',
		type: 'string',
		default: '',
		placeholder: 'com.android.settings',
		description: 'Android package name or iOS bundle ID',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['openApp', 'stopApp', 'openUrl'],
			},
		},
	},
	{
		displayName: 'Activity',
		name: 'directActivity',
		type: 'string',
		default: '',
		placeholder: '.MainActivity',
		description: 'Optional Android activity name when opening an app',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['openApp'],
			},
		},
	},
	{
		displayName: 'Target URL',
		name: 'directOpenUrl',
		type: 'string',
		default: '',
		placeholder: 'https://example.com',
		description: 'Web URL or custom scheme URL to open on the device',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['openUrl'],
			},
		},
	},
	{
		displayName: 'Clipboard Text',
		name: 'clipboardText',
		type: 'string',
		default: '',
		description: 'Text to write to the phone clipboard (empty string clears clipboard)',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['setClipboard'],
			},
		},
	},
	{
		displayName: 'Wait Duration (Ms)',
		name: 'waitMs',
		type: 'number',
		typeOptions: { minValue: 1, maxValue: 30000 },
		default: 1000,
		description: 'Milliseconds to wait (1 to 30000)',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
				turnMode: ['direct'],
				directInputMode: ['builder'],
				directActionType: ['wait'],
			},
		},
	},
	{
		displayName: 'Wait for Completion',
		name: 'interactWaitForCompletion',
		type: 'boolean',
		default: true,
		description: 'Whether to poll until the interact turn finishes and return its result',
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
			},
		},
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: {
			show: {
				resource: ['interact'],
				operation: ['start', 'continue'],
			},
		},
		options: [
			{
				displayName: 'Capture Captions',
				name: 'captureCaptions',
				type: 'boolean',
				default: true,
				description: 'Whether to expand full video captions when video format is requested',
			},
			{
				displayName: 'Device ID',
				name: 'device',
				type: 'string',
				default: '',
				description: 'ID of the phone to run on (Start Turn only)',
			},
			{
				displayName: 'Formats',
				name: 'formats',
				type: 'multiOptions',
				options: [
					{ name: 'Markdown', value: 'markdown' },
					{ name: 'Screenshot', value: 'screenshot' },
					{ name: 'Video', value: 'video' },
				],
				default: [],
				description: 'Optional document formats to read from the screen after the turn ends',
			},
			{
				displayName: 'Fresh Launch',
				name: 'freshLaunch',
				type: 'boolean',
				default: false,
				description: 'Whether to stop and cold-launch the app (Start Turn with URL only)',
			},
			{
				displayName: 'Halt on Interruption',
				name: 'haltOnInterruption',
				type: 'boolean',
				default: false,
				description: 'Whether to refuse actions immediately when a popup or passcode prompt appears',
			},
			{
				displayName: 'Live View Expires In (Seconds)',
				name: 'expiresIn',
				type: 'number',
				typeOptions: { minValue: 30, maxValue: 21600 },
				default: 0,
				description: 'Shorten the live view link lifetime in seconds (Start Turn only)',
			},
			{
				displayName: 'Max Seconds Per Video',
				name: 'maxSecondsPerVideo',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 600 },
				default: 120,
				description: 'Maximum seconds to watch a video when video format is requested',
			},
			{
				displayName: 'Poll Interval (Seconds)',
				name: 'pollIntervalSeconds',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 60 },
				default: 2,
				description: 'Seconds between status checks while waiting for completion',
			},
			{
				displayName: 'Read Mode',
				name: 'read',
				type: 'options',
				options: [
					{ name: 'Default (Hybrid)', value: '' },
					{ name: 'Hybrid', value: 'hybrid' },
					{ name: 'Screen', value: 'screen' },
					{ name: 'Tree', value: 'tree' },
				],
				default: '',
				description: 'How Lusor reads the screen during this turn',
			},
			{
				displayName: 'Stealth Input',
				name: 'stealth',
				type: 'boolean',
				default: false,
				description: 'Whether to send direct tap, fill, type, or swipe as human-like input',
			},
			{
				displayName: 'Timeout (Seconds)',
				name: 'timeoutSeconds',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 3600 },
				default: 300,
				description: 'Maximum seconds to wait when polling for completion',
			},
			{
				displayName: 'Workspace ID',
				name: 'workspaceId',
				type: 'string',
				default: '',
				description: 'Optional workspace UUID for keys that can reach multiple workspaces',
			},
		],
	},
	{
		displayName: 'Prompt',
		name: 'agentPrompt',
		type: 'string',
		typeOptions: {
			rows: 4,
		},
		required: true,
		default: '',
		placeholder: 'Open Settings and return the device model and OS version',
		description: 'Plain-language task for the mobile agent to execute on a phone',
		displayOptions: {
			show: {
				resource: ['agent'],
				operation: ['run'],
			},
		},
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: {
			show: {
				resource: ['agent'],
				operation: ['run'],
			},
		},
		options: [
			{
				displayName: 'Callback URL',
				name: 'callbackUrl',
				type: 'string',
				default: '',
				placeholder: 'https://example.com/webhooks/lusor',
				description:
					'Optional HTTPS URL to receive a signed run.completed or run.failed webhook when this agent run finishes',
			},
			{
				displayName: 'Device ID',
				name: 'device',
				type: 'string',
				default: '',
				description: 'ID of the phone to run on when the workspace has multiple phones',
			},
			{
				displayName: 'Live View Expires In (Seconds)',
				name: 'expiresIn',
				type: 'number',
				typeOptions: { minValue: 30, maxValue: 21600 },
				default: 0,
				description: 'Shorten the live view link lifetime in seconds (0 uses server default)',
			},
			{
				displayName: 'Max Credits',
				name: 'maxCredits',
				type: 'number',
				typeOptions: { minValue: 1 },
				default: 0,
				description: 'Maximum credits this run may spend (0 uses workspace default)',
			},
			{
				displayName: 'Output JSON Schema',
				name: 'schema',
				type: 'json',
				default: '',
				description: 'Optional JSON Schema that the final answer must satisfy',
			},
			{
				displayName: 'Poll Interval (Seconds)',
				name: 'pollIntervalSeconds',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 60 },
				default: 2,
				description: 'Seconds between status checks while waiting for completion',
			},
			{
				displayName: 'Read Mode',
				name: 'read',
				type: 'options',
				options: [
					{ name: 'Default (Hybrid)', value: '' },
					{ name: 'Hybrid', value: 'hybrid' },
					{ name: 'Screen', value: 'screen' },
					{ name: 'Tree', value: 'tree' },
				],
				default: '',
				description: 'How Lusor reads the screen during this agent task',
			},
			{
				displayName: 'Timeout (Seconds)',
				name: 'timeoutSeconds',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 3600 },
				default: 600,
				description: 'Maximum seconds to wait when polling for completion',
			},
			{
				displayName: 'Workspace ID',
				name: 'workspaceId',
				type: 'string',
				default: '',
				description: 'Optional workspace UUID for keys that can reach multiple workspaces',
			},
		],
	},
	{
		displayName: 'Device ID',
		name: 'deviceId',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'dev_12345',
		description: 'The ID of the phone to retrieve',
		displayOptions: {
			show: {
				resource: ['device'],
				operation: ['get'],
			},
		},
	},
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: {
			show: {
				resource: ['scrape', 'search', 'crawl', 'interact', 'agent', 'device'],
				operation: ['getStatus', 'getErrors', 'getState', 'stop', 'list', 'get'],
			},
		},
		options: [
			{
				displayName: 'Live View Expires In (Seconds)',
				name: 'expiresIn',
				type: 'number',
				typeOptions: { minValue: 30, maxValue: 21600 },
				default: 0,
				description: 'Optional live view link lifetime in seconds for status reads',
			},
			{
				displayName: 'Workspace ID',
				name: 'workspaceId',
				type: 'string',
				default: '',
				description: 'Optional workspace UUID for keys that can reach multiple workspaces',
			},
		],
	},
];
