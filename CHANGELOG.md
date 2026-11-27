# Changelog

## 0.2.0 (27 Nov 2026)

- **Run Recipe**: run one of Ahel's recipes (several actions chained into one job) under a total you set, or price it with Quote Only. The built-in recipes are local business leads with emails, work emails for a list (checked), an enriched company list, and a pre-call brief. Any other recipe works by ID. List recipes take every incoming item as one list, in runs of 25, and each row goes back to its item.
- **Get Run** (Recipe): read a recipe run by its ID. Reading a run that is still going moves it on.
- A **Resource** field (Action, Recipe) now groups the operations. Workflows saved with 0.1.0 have no resource field; they read the default, Action, and keep working unchanged.
- "Run Task" is now **Run Action**, and the Task field is now **Action**. The saved values (`runTask`, `task`) are unchanged.
- Links point to pages that exist: the Catalog, the page for agents and builders, the OpenAPI description, and API keys under Organization settings.
- Ten example workflows with sticky notes in `examples/`.
- **Put Answer Under** (Options): puts an action's answer under one field, so chained Ahel steps no longer overwrite each other's fields (`employees` from tax figures was replaced by the annual report's).
- **Arguments From Fields** reads dotted paths into an earlier answer, such as `registry_number=register.registry_number`.
- Register actions that answer rows wrapped twice (`{data: {data: {...}}}`: profile, tax figures, annual figures) now put their fields on the item instead of under `data`.
- The canvas subtitle shows the action id or recipe (`companies.tax.quarterly`, `recipe: local-leads`) instead of the internal operation name (`runTask`).
- Five more examples in `examples/local/` that run on Ahel's own data with no other account.

## 0.1.0 (3 Nov 2026)

- First release: Find Work Email, Check a European Company, Run Task, Run a List.
