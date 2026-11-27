import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodeListSearchResult,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError, randomString, sleep } from 'n8n-workflow';

import {
	AhelApiError,
	AhelClient,
	chunkLines,
	cleanDomain,
	parseArgumentsJson,
	placeAnswer,
	recipeItems,
	rowArguments,
	runRows,
	type AhelFetch,
	type RunOptions,
} from './client';

/** Ahel's API through n8n's own HTTP helper, which adds the credential's header. */
function transportFor(context: IExecuteFunctions | ILoadOptionsFunctions): AhelFetch {
	return async (request) => {
		const options: IHttpRequestOptions = {
			method: request.method,
			url: request.url,
			headers: request.headers,
			json: true,
			timeout: request.timeoutMs,
			returnFullResponse: true,
			ignoreHttpStatusErrors: true,
			...(request.body ? { body: request.body } : {}),
		};
		const response = (await context.helpers.httpRequestWithAuthentication.call(
			context,
			'ahelApi',
			options,
		)) as { statusCode: number; headers?: IDataObject; body: unknown };
		return { status: response.statusCode, headers: response.headers ?? {}, body: response.body };
	};
}

async function clientFor(context: IExecuteFunctions | ILoadOptionsFunctions, minGapMs?: number) {
	const credentials = await context.getCredentials('ahelApi');
	return new AhelClient({
		baseUrl: typeof credentials.baseUrl === 'string' ? credentials.baseUrl : undefined,
		fetch: transportFor(context),
		sleep,
		newKey: () => `n8n_${randomString(32)}`,
		...(minGapMs ? { minGapMs } : {}),
	});
}

function runOptionsAt(context: IExecuteFunctions, index: number): RunOptions {
	const options = context.getNodeParameter('options', index, {}) as IDataObject;
	return {
		...(options.tag ? { tag: String(options.tag) } : {}),
		...(Number(options.maxCostUsd) > 0 ? { maxCostUsd: Number(options.maxCostUsd) } : {}),
		maxItems: Number(options.maxResults ?? 1) || 1,
		timeoutSeconds: Number(options.timeoutSeconds ?? 60) || 60,
	};
}

/** Options → Put Answer Under: the field the answer goes under, or '' for on the item. */
function answerFieldAt(context: IExecuteFunctions, index: number): string {
	const options = context.getNodeParameter('options', index, {}) as IDataObject;
	return String(options.answerField ?? '').trim();
}

function taskIdAt(context: IExecuteFunctions, index: number): string {
	return String(context.getNodeParameter('task', index, '', { extractValue: true }) ?? '').trim();
}

function pairsAt(context: IExecuteFunctions, parameter: string, index: number): IDataObject {
	const fields = context.getNodeParameter(`${parameter}.field`, index, []) as Array<{ name: string; value: string }>;
	const args: IDataObject = {};
	for (const field of fields) if (field.name) args[field.name.trim()] = field.value;
	return args;
}

function runTaskArguments(context: IExecuteFunctions, index: number): IDataObject {
	const mode = context.getNodeParameter('argumentsMode', index, 'json') as string;
	if (mode === 'json') return parseArgumentsJson(context.getNodeParameter('argumentsJson', index, '{}'));
	return pairsAt(context, 'argumentFields', index);
}

function apiError(context: IExecuteFunctions, error: AhelApiError, itemIndex?: number): NodeApiError {
	return new NodeApiError(context.getNode(), { code: error.code, message: error.message } as JsonObject, {
		message: error.message,
		description: `Ahel answered ${error.code}${error.status ? ` (HTTP ${error.status})` : ''}.`,
		...(error.status ? { httpCode: String(error.status) } : {}),
		...(itemIndex === undefined ? {} : { itemIndex }),
	});
}

export class Ahel implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Ahel',
		name: 'ahel',
		icon: { light: 'file:ahel.svg', dark: 'file:ahel.dark.svg' },
		group: ['transform'],
		version: [1],
		// The canvas shows what runs: the action id, the recipe, or the operation's name.
		subtitle:
			'={{ $parameter["resource"] === "recipe" ? ($parameter["operation"] === "getRecipeRun" ? "recipe run: " + $parameter["recipeId"] : "recipe: " + ($parameter["recipe"] === "other" ? $parameter["recipeId"] : $parameter["recipe"])) : ({ findWorkEmail: "people.email.find", checkCompany: "companies.register.search" }[$parameter["operation"]] || (typeof $parameter["task"] === "string" ? $parameter["task"] : ($parameter["task"] || {}).value) || $parameter["operation"]) }}',
		description:
			'Run Ahel actions and recipes: find work emails, check European companies in the register, list local businesses, brief a call, or any action in the catalog. Every item carries its exact cost.',
		defaults: {
			name: 'Ahel',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [
			{
				name: 'ahelApi',
				required: true,
			},
		],
		properties: [
			// 0.1.0 had no resource: its saved workflows read the default, Action.
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Action', value: 'action', description: 'One data job from the catalog' },
					{ name: 'Recipe', value: 'recipe', description: 'Several actions chained into one ready-made job' },
				],
				default: 'action',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['action'] } },
				options: [
					{
						name: 'Check a European Company',
						value: 'checkCompany',
						action: 'Check a european company in the register',
						description: 'Look a company up in its official register by name and country (companies.register.search)',
					},
					{
						name: 'Find Work Email',
						value: 'findWorkEmail',
						action: 'Find a work email',
						description: 'Find the work email from a full name and the company domain (people.email.find)',
					},
					{
						name: 'Run a List',
						value: 'runList',
						action: 'Run an action for every incoming item',
						description: 'Run one action per incoming item, a few at a time, each row with its own cost',
					},
					// The value stays runTask so workflows saved with 0.1.0 keep working.
					{
						name: 'Run Action',
						value: 'runTask',
						action: 'Run an action',
						description: 'Run any action in the Ahel catalog, or only quote its price',
					},
				],
				default: 'findWorkEmail',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['recipe'] } },
				options: [
					{
						name: 'Get Run',
						value: 'getRecipeRun',
						action: 'Get a recipe run',
						description: 'Read a recipe run by its ID: its steps, rows and what it cost so far',
					},
					{
						name: 'Run Recipe',
						value: 'runRecipe',
						action: 'Run a recipe',
						description: 'Run a ready-made recipe (several actions chained into one job) under a total you set, or only quote it',
					},
				],
				default: 'runRecipe',
			},

			// ------------------------------------------------ run action / run a list
			{
				displayName: 'Action',
				name: 'task',
				type: 'resourceLocator',
				default: { mode: 'list', value: '' },
				required: true,
				description: 'The catalog action to run',
				displayOptions: { show: { operation: ['runTask', 'runList'] } },
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						placeholder: 'Search the catalog…',
						typeOptions: {
							searchListMethod: 'searchActions',
							searchable: true,
						},
					},
					{
						displayName: 'ID',
						name: 'id',
						type: 'string',
						placeholder: 'e.g. people.email.find',
					},
				],
			},
			{
				displayName: 'Arguments Mode',
				name: 'argumentsMode',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'JSON', value: 'json' },
					{ name: 'Key/Value Pairs', value: 'fields' },
				],
				default: 'json',
				displayOptions: { show: { operation: ['runTask'] } },
			},
			{
				displayName: 'Arguments (JSON)',
				name: 'argumentsJson',
				type: 'json',
				default: '{}',
				required: true,
				description:
					'The action\'s arguments, for example {"name": "Example Ltd", "country": "GB"}. Each action\'s inputs are listed at https://ahel.ai/catalog.',
				displayOptions: { show: { operation: ['runTask'], argumentsMode: ['json'] } },
			},
			{
				displayName: 'Arguments',
				name: 'argumentFields',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true },
				default: {},
				placeholder: 'Add Argument',
				displayOptions: { show: { operation: ['runTask'], argumentsMode: ['fields'] } },
				options: [
					{
						name: 'field',
						displayName: 'Argument',
						values: [
							{ displayName: 'Name', name: 'name', type: 'string', default: '' },
							{ displayName: 'Value', name: 'value', type: 'string', default: '' },
						],
					},
				],
			},
			{
				displayName: 'Quote Only',
				name: 'quoteOnly',
				type: 'boolean',
				default: false,
				description:
					'Whether to only price the run: answers the most it can reserve and the providers in order, and holds, runs and charges nothing',
				displayOptions: { show: { operation: ['runTask'] } },
			},

			// ------------------------------------------------ find work email
			{
				displayName: 'Full Name',
				name: 'fullName',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'e.g. Jane Doe',
				displayOptions: { show: { operation: ['findWorkEmail'] } },
			},
			{
				displayName: 'Company Domain',
				name: 'domain',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'e.g. example.com',
				description: 'The company website or domain; https:// and www. are removed.',
				displayOptions: { show: { operation: ['findWorkEmail'] } },
			},
			{
				displayName: 'Verify',
				name: 'verify',
				type: 'boolean',
				default: true,
				description:
					'Whether to check in the same run that the found address accepts mail (adds about $0.0011); the verdict is in the verification field',
				displayOptions: { show: { operation: ['findWorkEmail'] } },
			},

			// ------------------------------------------------ check a European company
			{
				displayName: 'Company Name',
				name: 'companyName',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'e.g. Example Ltd',
				displayOptions: { show: { operation: ['checkCompany'] } },
			},
			{
				displayName: 'Country',
				name: 'country',
				type: 'string',
				default: '',
				placeholder: 'e.g. EE',
				description: 'Two-letter country code (ISO 3166), for example EE, DE, FR or GB',
				displayOptions: { show: { operation: ['checkCompany'] } },
			},

			// ------------------------------------------------ run a list
			{
				displayName: 'Arguments From Fields',
				name: 'fieldMapping',
				type: 'string',
				default: '',
				placeholder: 'e.g. full_name=Name, domain=Website',
				description:
					'Which item fields to send, comma-separated: "domain" sends the field domain, "full_name=Name" sends the field Name as full_name, "registry_number=register.registry_number" reads a field inside an earlier answer. Empty sends every field.',
				displayOptions: { show: { operation: ['runList'] } },
			},
			{
				displayName: 'Extra Arguments',
				name: 'extraArguments',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true },
				default: {},
				placeholder: 'Add Argument',
				description: 'Arguments added to every row, for example verify = true',
				displayOptions: { show: { operation: ['runList'] } },
				options: [
					{
						name: 'field',
						displayName: 'Argument',
						values: [
							{ displayName: 'Name', name: 'name', type: 'string', default: '' },
							{ displayName: 'Value', name: 'value', type: 'string', default: '' },
						],
					},
				],
			},
			{
				displayName: 'Keep Input Fields',
				name: 'keepInputFields',
				type: 'boolean',
				default: true,
				description: 'Whether each output item keeps the fields of its input item next to the answer',
				displayOptions: { show: { operation: ['runList'] } },
			},
			{
				displayName: 'Parallel Runs',
				name: 'parallelRuns',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 5 },
				default: 3,
				description: 'How many rows run at once. Requests are spaced to stay under the workspace limit of 30 a minute.',
				displayOptions: { show: { operation: ['runList'] } },
			},

			// ------------------------------------------------ run recipe / get recipe run
			{
				displayName: 'Recipe',
				name: 'recipe',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Enriched Company List',
						value: 'company-list',
						description: 'Each company with its industry, size and its entry in the business register',
					},
					{
						name: 'Local Business Leads With Emails',
						value: 'local-leads',
						description: 'The businesses of one kind in one place, then the email addresses on their own websites',
					},
					{
						name: 'Other Recipe (by ID)',
						value: 'other',
						description: 'A recipe added after this node version: give its ID and inputs as JSON',
					},
					{
						name: 'Pre-Call Brief',
						value: 'pre-call-brief',
						description: 'One company and one person, looked up before a call',
					},
					{
						name: 'Work Emails for a List, Checked',
						value: 'checked-emails',
						description: 'A work email for each person, with a check on every address',
					},
				],
				default: 'local-leads',
				displayOptions: { show: { operation: ['runRecipe'] } },
			},
			{
				displayName: 'Recipe ID',
				name: 'recipeId',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'e.g. company-list',
				description: 'The recipe\'s ID, as GET https://ahel.ai/api/platform/v2/recipes lists it',
				displayOptions: { show: { operation: ['runRecipe'], recipe: ['other'] } },
			},
			{
				displayName: 'Recipe ID',
				name: 'recipeId',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'e.g. local-leads',
				description: 'The recipe the run belongs to (the recipe field of a Run Recipe item)',
				displayOptions: { show: { operation: ['getRecipeRun'] } },
			},
			{
				displayName: 'Run ID',
				name: 'recipeRunId',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'e.g. ={{ $json.run_id }}',
				description: 'The run_id a Run Recipe item carries. Reading a run that is still going moves it on.',
				displayOptions: { show: { operation: ['getRecipeRun'] } },
			},
			{
				displayName: 'Inputs (JSON)',
				name: 'recipeInputsJson',
				type: 'json',
				default: '{}',
				required: true,
				description: 'The recipe\'s inputs by name, as GET https://ahel.ai/api/platform/v2/recipes lists them',
				displayOptions: { show: { operation: ['runRecipe'], recipe: ['other'] } },
			},
			// local-leads: one run per item
			{
				displayName: 'Kind of Business',
				name: 'what',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'e.g. dentist',
				displayOptions: { show: { operation: ['runRecipe'], recipe: ['local-leads'] } },
			},
			{
				displayName: 'Place',
				name: 'where',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'e.g. Manchester, UK',
				description: 'A town, a district or a region',
				displayOptions: { show: { operation: ['runRecipe'], recipe: ['local-leads'] } },
			},
			{
				displayName: 'How Many',
				name: 'count',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 100 },
				default: 20,
				description: 'How many businesses to list, 1 to 100',
				displayOptions: { show: { operation: ['runRecipe'], recipe: ['local-leads'] } },
			},
			// pre-call-brief: one run per item
			{
				displayName: 'Company Domain',
				name: 'briefDomain',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'e.g. example.com',
				description: 'The company website or domain',
				displayOptions: { show: { operation: ['runRecipe'], recipe: ['pre-call-brief'] } },
			},
			{
				displayName: 'Person Name',
				name: 'briefPerson',
				type: 'string',
				default: '',
				placeholder: 'e.g. Jane Doe',
				description: 'The person you will speak to. Give the name, the LinkedIn URL, or both.',
				displayOptions: { show: { operation: ['runRecipe'], recipe: ['pre-call-brief'] } },
			},
			{
				displayName: 'LinkedIn URL',
				name: 'briefLinkedinUrl',
				type: 'string',
				default: '',
				placeholder: 'e.g. https://www.linkedin.com/in/profile-name',
				displayOptions: { show: { operation: ['runRecipe'], recipe: ['pre-call-brief'] } },
			},
			// checked-emails: the incoming items as one list
			{
				displayName: 'Full Name Field',
				name: 'nameField',
				type: 'string',
				default: 'full_name',
				required: true,
				description:
					'The incoming item field with the person\'s full name. All incoming items go as one list, up to 25 a run; a longer list runs in parts.',
				displayOptions: { show: { operation: ['runRecipe'], recipe: ['checked-emails'] } },
			},
			{
				displayName: 'Domain Field',
				name: 'domainField',
				type: 'string',
				default: 'domain',
				required: true,
				description: 'The incoming item field with the company domain or website',
				displayOptions: { show: { operation: ['runRecipe'], recipe: ['checked-emails'] } },
			},
			// company-list: the incoming items as one list
			{
				displayName: 'Company Field',
				name: 'companyField',
				type: 'string',
				default: 'domain',
				required: true,
				description:
					'The incoming item field with the company\'s domain, or its name. All incoming items go as one list, up to 25 a run; a longer list runs in parts.',
				displayOptions: { show: { operation: ['runRecipe'], recipe: ['company-list'] } },
			},
			{
				displayName: 'Country Field',
				name: 'countryField',
				type: 'string',
				default: '',
				placeholder: 'e.g. country',
				description:
					'Optional: the field with a two-letter country code (GB, DE, EE ...). With a name, it makes the register match sure.',
				displayOptions: { show: { operation: ['runRecipe'], recipe: ['company-list'] } },
			},
			{
				displayName: 'Quote Only',
				name: 'recipeQuoteOnly',
				type: 'boolean',
				default: false,
				description: 'Whether to only price the recipe: answers each step\'s most and the total, and runs nothing',
				displayOptions: { show: { operation: ['runRecipe'] } },
			},
			{
				displayName: 'Max Total Cost per Run (USD)',
				name: 'maxTotalCostUsd',
				type: 'number',
				typeOptions: { minValue: 0, numberPrecision: 4 },
				default: 1,
				required: true,
				description:
					'The most one recipe run may cost in all. A run priced above it does not start, and a run never goes over it. Use Quote Only to see the price first.',
				displayOptions: { show: { operation: ['runRecipe'], recipeQuoteOnly: [false] } },
			},
			{
				displayName: 'Recipe Options',
				name: 'recipeOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { operation: ['runRecipe', 'getRecipeRun'] } },
				options: [
					{
						displayName: 'Keep Input Fields',
						name: 'keepInputFields',
						type: 'boolean',
						default: true,
						description:
							'Whether each row of a list recipe keeps the fields of the item it came from, for example a sheet\'s row_number',
					},
					{
						displayName: 'One Item per Row',
						name: 'splitRows',
						type: 'boolean',
						default: true,
						description: 'Whether each row of the result is its own item. Off: one item per run, with rows and steps.',
					},
					{
						displayName: 'Wait Up To (Seconds)',
						name: 'waitSeconds',
						type: 'number',
						typeOptions: { minValue: 0, maxValue: 1800 },
						default: 300,
						description:
							'How long to read the run while it is going. If it is still going after that, the item has state running and its run_id for Get Recipe Run.',
					},
				],
			},

			// ------------------------------------------------ options
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { hide: { operation: ['runRecipe', 'getRecipeRun'] } },
				options: [
					{
						displayName: 'Max Cost per Run (USD)',
						name: 'maxCostUsd',
						type: 'number',
						typeOptions: { minValue: 0, numberPrecision: 4 },
						default: 0,
						description:
							'Refuse a run quoted above this, holding and charging nothing; only providers that fit are tried. 0 means no cap.',
					},
					{
						displayName: 'Max Results',
						name: 'maxResults',
						type: 'number',
						typeOptions: { minValue: 1, maxValue: 100 },
						default: 1,
						description: 'Most answer rows per run. The first row\'s fields are on the item; with more, all rows are under results.',
					},
					{
						displayName: 'Put Answer Under',
						name: 'answerField',
						type: 'string',
						default: '',
						placeholder: 'e.g. tax',
						description:
							'A field name to put the answer (with its cost_usd and run_id) under. The item then keeps its own fields and the answers of earlier Ahel steps, which would otherwise be overwritten where names repeat (name, employees, cost_usd). Empty puts the answer\'s fields on the item.',
					},
					{
						displayName: 'Tag',
						name: 'tag',
						type: 'string',
						default: '',
						placeholder: 'e.g. acme-corp',
						description:
							'Tags the run for usage by tag in Activity on ahel.ai: 1 to 64 lowercase letters, digits, dots, dashes or underscores. Never sent to a provider.',
					},
					{
						displayName: 'Timeout (Seconds)',
						name: 'timeoutSeconds',
						type: 'number',
						typeOptions: { minValue: 5, maxValue: 180 },
						default: 60,
						description: 'How long a run may take',
					},
				],
			},
		],
	};

	methods = {
		listSearch: {
			async searchActions(this: ILoadOptionsFunctions, filter?: string): Promise<INodeListSearchResult> {
				const client = await clientFor(this, 1);
				try {
					return { results: await client.search(filter ?? '') };
				} catch (error) {
					throw new NodeOperationError(this.getNode(), (error as Error).message);
				}
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const operation = this.getNodeParameter('operation', 0) as string;
		const client = await clientFor(this);
		if (operation === 'runList') return [await runList(this, client)];
		if (operation === 'runRecipe' || operation === 'getRecipeRun') return [await recipeOperation(this, client, operation)];

		const items = this.getInputData();
		const out: INodeExecutionData[] = [];
		for (let i = 0; i < items.length; i++) {
			try {
				const options = runOptionsAt(this, i);
				let json: IDataObject;
				if (operation === 'runTask') {
					const taskId = taskIdAt(this, i);
					const args = runTaskArguments(this, i);
					json = this.getNodeParameter('quoteOnly', i, false)
						? await client.quote(taskId, args, options)
						: await client.runChecked(taskId, args, options);
				} else if (operation === 'findWorkEmail') {
					json = await client.runChecked(
						'people.email.find',
						{
							full_name: String(this.getNodeParameter('fullName', i)).trim().replace(/\s+/g, ' '),
							domain: cleanDomain(String(this.getNodeParameter('domain', i))),
							verify: this.getNodeParameter('verify', i, true) as boolean,
						},
						options,
					);
				} else if (operation === 'checkCompany') {
					const country = String(this.getNodeParameter('country', i, '')).trim().toUpperCase();
					json = await client.runChecked(
						'companies.register.search',
						{ name: String(this.getNodeParameter('companyName', i)).trim(), ...(country ? { country } : {}) },
						options,
					);
				} else {
					throw new NodeOperationError(this.getNode(), `Unknown operation "${operation}"`, { itemIndex: i });
				}
				const answerField = answerFieldAt(this, i);
				out.push({ json: answerField ? { ...items[i].json, ...placeAnswer(json, answerField) } : json, pairedItem: { item: i } });
			} catch (error) {
				if (this.continueOnFail()) {
					out.push({
						json: { error: (error as Error).message, ...(error instanceof AhelApiError ? { error_code: error.code } : {}) },
						pairedItem: { item: i },
					});
					continue;
				}
				if (error instanceof AhelApiError) throw apiError(this, error, i);
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}
		return [out];
	}
}

/** Every incoming item as one run of the same action (client.ts runRows). The
 *  node fails only when every row failed; otherwise failed rows carry error. */
async function runList(context: IExecuteFunctions, client: AhelClient): Promise<INodeExecutionData[]> {
	const items = context.getInputData();
	const parallel = Number(context.getNodeParameter('parallelRuns', 0, 3)) || 1;
	const { rows, errors } = await runRows(
		client,
		items.length,
		(i) => ({
			taskId: taskIdAt(context, i),
			args: {
				...rowArguments(items[i].json, String(context.getNodeParameter('fieldMapping', i, ''))),
				...pairsAt(context, 'extraArguments', i),
			},
			options: runOptionsAt(context, i),
			base: (context.getNodeParameter('keepInputFields', i, true) as boolean) ? { ...items[i].json } : {},
			answerField: answerFieldAt(context, i),
		}),
		parallel,
	);
	if (items.length && errors.length === items.length && !context.continueOnFail()) {
		const first = errors[0];
		if (first.error instanceof AhelApiError) throw apiError(context, first.error, first.index);
		throw new NodeOperationError(context.getNode(), first.error, { itemIndex: first.index });
	}
	return rows.map((json, i) => ({ json, pairedItem: { item: i } }));
}

/** One recipe run to make: its inputs, and the input items it came from. */
interface RecipeUnit {
	recipe: string;
	inputs: IDataObject;
	/** The input item behind each line (list recipes) or the one item (the others). */
	sources: number[];
	/** Read at this item: the cap, Quote Only and the options. */
	at: number;
}

const LIST_RECIPES = new Set(['checked-emails', 'company-list']);

const fieldText = (item: IDataObject, field: string): string => {
	const value = field ? item[field.trim()] : undefined;
	return value === undefined || value === null ? '' : String(value).replace(/\s+/g, ' ').trim();
};

/** One incoming item as a list line, or why it gives none. */
function listLine(context: IExecuteFunctions, recipe: string, item: IDataObject): string | { skip: string } {
	if (recipe === 'checked-emails') {
		const nameField = String(context.getNodeParameter('nameField', 0, 'full_name'));
		const domainField = String(context.getNodeParameter('domainField', 0, 'domain'));
		const name = fieldText(item, nameField);
		const domain = cleanDomain(fieldText(item, domainField));
		if (!name || !domain) return { skip: `The item has no ${!name ? nameField : domainField}; it was not sent.` };
		return `${name}, ${domain}`;
	}
	const company = fieldText(item, String(context.getNodeParameter('companyField', 0, 'domain')));
	const countryField = String(context.getNodeParameter('countryField', 0, ''));
	const country = countryField ? fieldText(item, countryField).toUpperCase() : '';
	if (!company) return { skip: 'The item has no company; it was not sent.' };
	return /^[A-Z]{2}$/.test(country) ? `${company}, ${country}` : company;
}

function recipeInputsAt(context: IExecuteFunctions, recipe: string, index: number): IDataObject {
	if (recipe === 'local-leads') {
		return {
			what: String(context.getNodeParameter('what', index)).trim(),
			where: String(context.getNodeParameter('where', index)).trim(),
			count: Number(context.getNodeParameter('count', index, 20)) || 20,
		};
	}
	if (recipe === 'pre-call-brief') {
		const person = String(context.getNodeParameter('briefPerson', index, '')).trim();
		const linkedin = String(context.getNodeParameter('briefLinkedinUrl', index, '')).trim();
		return {
			domain: cleanDomain(String(context.getNodeParameter('briefDomain', index))),
			...(person ? { person } : {}),
			...(linkedin ? { linkedin_url: linkedin } : {}),
		};
	}
	return parseArgumentsJson(context.getNodeParameter('recipeInputsJson', index, '{}'));
}

/** Run Recipe and Get Recipe Run. A list recipe takes every incoming item as
 *  one list (25 lines a run); the others run once per item. */
async function recipeOperation(
	context: IExecuteFunctions,
	client: AhelClient,
	operation: 'runRecipe' | 'getRecipeRun',
): Promise<INodeExecutionData[]> {
	const items = context.getInputData();
	const out: INodeExecutionData[] = [];
	const failed = (error: unknown, index: number) => {
		if (context.continueOnFail()) {
			out.push({
				json: { error: (error as Error).message, ...(error instanceof AhelApiError ? { error_code: error.code } : {}) },
				pairedItem: { item: index },
			});
			return;
		}
		if (error instanceof AhelApiError) throw apiError(context, error, index);
		throw new NodeOperationError(context.getNode(), error as Error, { itemIndex: index });
	};
	const recipeOptionsAt = (index: number) => context.getNodeParameter('recipeOptions', index, {}) as IDataObject;

	if (operation === 'getRecipeRun') {
		for (let i = 0; i < items.length; i++) {
			try {
				const options = recipeOptionsAt(i);
				const view = await client.recipeRead(
					String(context.getNodeParameter('recipeId', i)),
					String(context.getNodeParameter('recipeRunId', i)),
					Number(options.waitSeconds ?? 0) || 0,
				);
				for (const json of recipeItems(view, options.splitRows !== false)) out.push({ json, pairedItem: { item: i } });
			} catch (error) {
				failed(error, i);
			}
		}
		return out;
	}

	const choice = String(context.getNodeParameter('recipe', 0));
	const units: RecipeUnit[] = [];
	if (LIST_RECIPES.has(choice)) {
		const lines: Array<{ line: string; index: number }> = [];
		for (let i = 0; i < items.length; i++) {
			const line = listLine(context, choice, items[i].json);
			if (typeof line === 'string') lines.push({ line, index: i });
			else out.push({ json: { ...items[i].json, error: line.skip, error_code: 'not_sent', run_cost_usd: 0 }, pairedItem: { item: i } });
		}
		for (const part of chunkLines(lines)) {
			units.push({
				recipe: choice,
				inputs: { [choice === 'checked-emails' ? 'people' : 'companies']: part.map((entry) => entry.line) },
				sources: part.map((entry) => entry.index),
				at: 0,
			});
		}
	} else {
		for (let i = 0; i < items.length; i++) {
			try {
				const recipe = choice === 'other' ? String(context.getNodeParameter('recipeId', i)).trim() : choice;
				units.push({ recipe, inputs: recipeInputsAt(context, choice, i), sources: [i], at: i });
			} catch (error) {
				failed(error, i);
			}
		}
	}

	for (const unit of units) {
		const first = unit.sources[0] ?? 0;
		try {
			if (context.getNodeParameter('recipeQuoteOnly', unit.at, false)) {
				out.push({ json: await client.recipeQuote(unit.recipe, unit.inputs), pairedItem: { item: first } });
				continue;
			}
			const options = recipeOptionsAt(unit.at);
			const view = await client.recipeRun(
				unit.recipe,
				unit.inputs,
				Number(context.getNodeParameter('maxTotalCostUsd', unit.at, 0)),
				Number(options.waitSeconds ?? 300),
			);
			const rows = recipeItems(view, options.splitRows !== false);
			// A list recipe answers one row per line, in order: each row goes back to its item.
			const matched = LIST_RECIPES.has(unit.recipe) && options.splitRows !== false && rows.length === unit.sources.length;
			const keep = options.keepInputFields !== false;
			rows.forEach((json, k) => {
				const source = matched ? unit.sources[k] : first;
				out.push({ json: matched && keep ? { ...items[source].json, ...json } : json, pairedItem: { item: source } });
			});
		} catch (error) {
			failed(error, first);
		}
	}
	return out;
}
