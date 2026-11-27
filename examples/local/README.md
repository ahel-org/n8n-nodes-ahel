# Five workflows on Ahel's own data

Built and run end to end on n8n 2.49.6 with node 0.2.0 from this repository, on 26 Nov 2026. They need only n8n's built-in nodes and an **Ahel API** credential: no Google, Slack or other accounts. Import a file (**Workflows → Import from File**), pick your Ahel credential on each Ahel node, and press **Execute workflow**.

| Workflow | What it does | Trigger | Ahel operations | Cost on our run | Time |
|---|---|---|---|---|---|
| `new-companies-in-estonia-this-week.json` | Companies the Estonian register entered in the last 7 days, with activity, legal form, city and status, upserted into a data table | Manual + every Monday 08:00 | `companies.register.new` | $0 (free), 25 companies | 1.8 s |
| `who-won-public-contracts-this-month.json` | Estonian public contracts concluded this month that match a keyword, saved per award, plus the total won per company | Manual + every day 07:00 | `companies.procurement.contracts` | $0.004, 50 awards, 41 winners | 2.2 s |
| `register-facts-and-figures-for-a-company-list.json` | For a typed list of companies: the register entry, the latest quarterly tax figures and the latest annual report figures, one row each | Manual + 1st of the month 06:00 | `companies.register.search`, `companies.tax.quarterly`, `companies.financials.annual` (Run a List) | $0.064 for 4 companies | 23.7 s |
| `company-brief-on-request-webhook.json` | `GET /webhook/company-brief?name=...&country=EE` answers a short brief as JSON: register facts, latest quarter, management board, filed contacts; 404 when the register has no such company | Manual + Webhook | `companies.register.search` (Check a European Company), `companies.trace`, `companies.tax.quarterly` | $0.006 per question | 4.5 s |
| `weekly-tender-watch-only-new.json` | EU tenders (TED) for a keyword in a country from the last 14 days; only notices not seen in an earlier run are saved and reported | Manual + every Monday 08:00 | `procurement.tenders.search` | $0.004; 12 new on the first run, 0 on the second | 1.7 s |

Prices are Ahel's at the time of the run; each Ahel node has a **Max Cost per Run** so a changed price cannot surprise you.

## Data tables

The workflows write to n8n data tables, found **by name**. Create them first (**Overview → Data tables → Create**) with these columns (all text unless marked number):

- `ee_new_companies`: registry_code, name, registered_date, legal_form, activity, activity_code, city, status, date_basis, found_on
- `ee_contract_awards`: contract_key, notice_id, title, winner_name, winner_registry_code, buyer_name, value (number), currency, concluded_on, cpv_main, register_page, keyword
- `company_figures`: registry_code, asked_for, name, legal_form, status, founded, city, activity, tax_year (number), latest_quarter, employees_latest_quarter (number), turnover_latest_quarter (number), labour_taxes_latest_quarter (number), annual_period_end, revenue (number), assets (number), annual_employees (number), currency, cost_usd (number), checked_on
- `tender_watch`: notice_id, title, buyer, buyer_country, published, deadline, value (number), cpv, notice_type, link, keyword, first_seen_on

The company brief needs no table: it answers the webhook. Publish that workflow to make the production URL live.

The company list workflow uses two options added after 0.1.0: **Put Answer Under** (each Ahel step keeps its answer under its own field) and dotted paths in **Arguments From Fields**.
