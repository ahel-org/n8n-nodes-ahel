# n8n-nodes-ahel

An n8n community node for [Ahel](https://ahel.ai). It runs Ahel **actions** (single data jobs) and **recipes** (several actions chained into one job), paid per run from one prepaid balance. You can find and check work emails, look companies up in their official registers, list local businesses with their emails, brief yourself before a call, or run any action in [the Ahel Catalog](https://ahel.ai/catalog). Every output item carries the exact cost of its run.

## Install

In n8n: **Settings → Community nodes → Install**, enter `n8n-nodes-ahel`, and confirm.

Self-hosted from the command line: run `npm install --legacy-peer-deps n8n-nodes-ahel` in your n8n custom nodes folder (`~/.n8n/nodes`), then restart n8n. Without `--legacy-peer-deps`, npm also installs the `n8n-workflow` peer, whose native dependencies may fail to build; n8n itself already provides it.

Package: [npmjs.com/package/n8n-nodes-ahel](https://www.npmjs.com/package/n8n-nodes-ahel). It is published from this repository's GitHub Actions with provenance.

## Credentials

1. Sign in at [ahel.ai](https://ahel.ai).
2. Open **Organization settings → API keys** ([ahel.ai/app/settings/organization?tab=keys](https://ahel.ai/app/settings/organization?tab=keys)) and create a key (`ahel_tk_...`). A key can carry a daily spending cap.
3. In n8n, create an **Ahel API** credential and paste the key. The node sends it in the `X-Ahel-Token` header. Leave **Base URL** as `https://ahel.ai`.

The credential test reads your balance (`GET /api/platform/v2/balance`). It costs nothing.

## Operations

### Action

| Operation | What it runs | Inputs |
|---|---|---|
| **Find Work Email** | `people.email.find` | Full name; company domain (a website URL works too); **Verify** (on by default: checks in the same run that the address accepts mail) |
| **Check a European Company** | `companies.register.search` | Company name; two-letter country code (EE, DE, FR, GB, ...) |
| **Run Action** | Any catalog action | Action (search the catalog in the dropdown, or type an id); arguments as JSON or as key/value pairs; **Quote Only** |
| **Run a List** | One action per incoming item | Action; **Arguments From Fields** (`full_name=Name, domain` sends the field `Name` as `full_name` and `domain` as is; `registry_number=register.registry_number` reads inside an earlier answer; empty sends every field); extra arguments for every row; parallel runs (1 to 5) |

Options on every action operation:

- **Max Cost per Run (USD)**: Ahel only tries providers that fit under it, and refuses a run quoted above it. Nothing is held or charged for a refused run.
- **Tag**: shows the run under that tag in Activity on ahel.ai, for example one tag per client. It is never sent to a provider.
- **Max Results**: how many answer rows a run may return (default 1).
- **Timeout (Seconds)**: how long a run may take (5 to 180).
- **Put Answer Under**: a field name to put the answer (with its `cost_usd` and `run_id`) under, so the item keeps its own fields and earlier Ahel answers. Without it, a second Ahel step overwrites fields with the same name (`name`, `employees`, `cost_usd`).

### Recipe

| Operation | What it does |
|---|---|
| **Run Recipe** | Runs a recipe under a total you set (**Max Total Cost per Run**), or with **Quote Only** prices it and runs nothing. |
| **Get Run** | Reads a recipe run by its `run_id`: its steps, its rows and what it cost so far. Reading a run that is still going moves it on. |

The recipes:

| Recipe | Inputs | Each row |
|---|---|---|
| **Local Business Leads With Emails** (`local-leads`) | Kind of business, place, how many (1 to 100). One run per incoming item. | business, address, phone, website, rating, emails |
| **Work Emails for a List, Checked** (`checked-emails`) | All incoming items as one list: the full name field and the domain field. | name, domain, email, email_check |
| **Enriched Company List** (`company-list`) | All incoming items as one list: the company field (a domain or a name) and, optionally, a country code field. | company, industry, employees, country, register_name, register_match, registry_code, legal_form, status, founded, ... |
| **Pre-Call Brief** (`pre-call-brief`) | Company domain, plus the person's name, their LinkedIn URL, or both. One run per incoming item. | company, industry, employees, description, person, title, headline, location, ... |
| **Other Recipe (by ID)** | A recipe ID and its inputs as JSON, for recipes added after this version. | as the recipe answers |

A list recipe takes up to 25 lines a run. A longer list runs in parts of 25, and each part is one run under the cap. Each row goes back to the item it came from, keeping that item's fields (turn off **Keep Input Fields** to drop them). So a Google Sheets `row_number` survives for the write-back. An item without the field it needs is not sent; its output item has `error_code: not_sent`.

Recipe options: **One Item per Row** (on by default; off gives one item per run with `rows` and `steps`), **Keep Input Fields**, and **Wait Up To (Seconds)** (default 300). If a run is still going when the wait ends, the item has `state: running` and its `run_id`, so a later **Get Run** can pick it up.

The list of recipes, with their inputs: `GET https://ahel.ai/api/platform/v2/recipes`.

## Output

**Actions.** One item per run. The first answer row's fields are on the item. When a run returns several rows, all of them are under `results`. Every item also has:

| Field | Meaning |
|---|---|
| `cost_usd` | What this run was charged, exactly as Ahel's ledger records it (what Ahel pays for the data plus its 10% margin). A miss is usually free. While a run is still going, this is the amount held for it. |
| `charge_status` | `charged`, `released` or `not_charged` once settled; `pending` while running |
| `provider` | The provider that answered |
| `run_id` | Ahel's run id. Look it up in Activity on ahel.ai. |
| `found` | Whether the run returned any rows |
| `verification` | Find Work Email with Verify: `valid`, `invalid` or `risky` |
| `task`, `state` | The capability that ran and the run's final state |

**Recipes.** One item per row. Each item has the row's fields plus `recipe`, `run_id`, `state` (`finished` or `running`), `run_cost_usd` (what the whole run was charged), `max_cost_usd` and `row_index`.

**Quote Only** runs nothing. For an action, its item has `quote_only: true`, `cost_usd` (the most the run can reserve; only the exact cost is ever charged), the providers in the order they would be tried (`attempt_plan`), `available_usd` and `quote_id`. For a recipe, it has `cost_usd` (the most the whole run can cost), each step's `max_usd`, `balance_usd` and `covered`.

**Run a List** keeps the input item's fields next to the answer (turn off **Keep Input Fields** to drop them). A row that is refused or fails keeps its place, with `error` and `error_code`, so the rows already paid for are never lost. The node fails only when every row failed. Set the node's **On Error** to continue if you never want it to fail.

## Errors

When Ahel refuses a call, the node error carries Ahel's own message and code. Common ones:

| Code | What to do |
|---|---|
| `insufficient_balance` | Top up at [ahel.ai/app/settings/billing](https://ahel.ai/app/settings/billing) |
| `max_cost_exceeded` | The run is quoted above your Max Cost. Raise it, or leave it at 0. |
| `refused`, `quote_refused` | A recipe run priced above Max Total Cost, or one that cannot start; the message says which |
| `spend_cap_exceeded` | The API key's daily cap is reached |
| `invalid_arguments` | An argument is missing or has the wrong form; the message names it |
| `invalid_token`, `token_revoked` | Create a new key and update the credential |

Ahel limits how many requests a workspace sends each minute. The node spaces its requests to stay under the limit. On a `429 rate_limited` it waits the `Retry-After` seconds and tries again. Each run carries an idempotency key, so a retried request never runs or charges twice.

## As an AI agent tool

The node can be used as a tool by n8n's AI Agent. Pick **Run Action** and let the model fill the arguments, for example `{{ JSON.stringify({ domain: $fromAI('domain') }) }}`, and set a **Max Cost per Run** on each tool.

## Example workflows

Import from `examples/` (in n8n: **Workflows → Import from File**). Each one has sticky notes explaining its steps:

- `local-business-leads-to-google-sheets.json`: a form asks for a kind of business and a place; the run is priced first; the leads land in a Google Sheet.
- `weekly-local-leads-signed-webhook.json`: Ahel runs the recipe every week and posts the rows to n8n, signed; n8n checks the signature and saves them.
- `checked-work-emails-for-a-google-sheet.json`: a work email for each person in a sheet, checked, written back to its row.
- `enrich-new-hubspot-companies.json`: new HubSpot companies get industry, size and their register entry.
- `pre-call-brief-from-your-calendar.json`: a short brief for each outside meeting today, in your inbox.
- `ai-research-agent-with-ahel-tools.json`: a chat agent that researches companies with Ahel actions as its tools.
- `qualify-and-route-inbound-leads.json`: a contact form lead is looked up and routed to HubSpot or a sheet.
- `weekly-competitor-news-digest.json`: a weekly news digest on your competitors, in Slack.
- `hiring-signals-from-target-accounts.json`: the open roles at your target accounts that signal a need.
- `draft-replies-to-new-google-reviews.json`: reply drafts for new low Google reviews, for a person to approve.
- `enrich-google-sheet-with-work-emails.json` and `check-new-crm-companies-in-register.json`: the 0.1.0 examples, unchanged.
- `local/`: five workflows on Ahel's own register, tax, procurement and tender data that need no other account (new companies, contract winners, figures for a company list, a company brief webhook, a weekly tender watch). See `examples/local/README.md`.

## Prices

Prices come from Ahel at run time; the node never prices anything itself. You see the price before a run: use **Quote Only**, or open any action or recipe in [the Ahel Catalog](https://ahel.ai/catalog).

Work emails are personal data. Use them for relevant B2B outreach, honour opt-outs and follow the rules where you sell, such as the GDPR in the EU.

## Development

```sh
npm install
npm run build   # n8n-node build
npm run lint    # n8n's community node lint rules
npm test        # unit tests: request building and output mapping against a fake fetch
npm run dev     # a local n8n with the node loaded
```

The package has no runtime dependencies. HTTP goes through n8n's own request helper with the credential.

To try a build in a local n8n:

```sh
npm run build
mkdir -p /tmp/n8n/custom/n8n-nodes-ahel && cp -R package.json dist /tmp/n8n/custom/n8n-nodes-ahel/
docker run -d --name n8n -p 5678:5678 -e N8N_CUSTOM_EXTENSIONS=/home/node/.n8n/custom \
  -e N8N_SECURE_COOKIE=false -v /tmp/n8n:/home/node/.n8n docker.n8n.io/n8nio/n8n:latest
```

Then open http://localhost:5678, add an **Ahel API** credential and search for "Ahel" in the node panel.

## Links

- [The Ahel Catalog](https://ahel.ai/catalog): every action and recipe the node can call, with its inputs and price
- [Ahel for agents and builders](https://ahel.ai/agents)
- [The API description (OpenAPI)](https://ahel.ai/openapi.json)
- [n8n community nodes](https://docs.n8n.io/integrations/community-nodes/)
- Support: support@ahel.ai

## Licence

[MIT](LICENSE)
