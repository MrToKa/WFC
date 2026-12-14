# 2JCP engineering and installations management app

## Pilot scope

The pilot starts from main at b3fa77b290224cb9f793b395b8d3dacff8d5a4bb. Deploy the API and web client together. The catalog belongs to the installation. Engineering inputs, project files, model selection and permissions remain scoped to the current project. System identifiers and resolver revision live in shared/reportVariables.ts. Increment the revision whenever a resolver or its format changes.

- Engineers and system administrators can open Reports Variables, search, preview and check Word templates.
- Administrators add global text constants and aliases, review drafts, publish and restore versions. Publish requires a reason. Changes affect all projects.
- Project settings contains calculation inputs, routing policies and report template assignments. Existing links to the old Variables API tab route authorized users directly to the catalog.
- A report uses the current catalog and drawing snapshot. If either changes before finalization, refresh and generate a new report. Completed retries keep their original receipts.

## Stage 2 · Cable list and Trays

- Click a row or press Enter to inspect it. Escape closes the preview. Use Table layout to change density, widths and order. The existing Cable list Columns command still controls which fields are visible. Hold Shift while sorting to add a column.
- Layout preferences are local to the account and browser. The current tab remembers the search, filters, sort, page, scroll and selection per project. Cable Excel export uses the text search and visible columns. Tray Excel export covers the project. Quick filters only change the on-screen list.
- Compare trays uses saved measurements. A negative free width may reflect a geometric overlap even when bottom-row occupancy fits. The reserve reduction already includes the deficit. Keep the mechanical load assessment separate.
- Resolver revision 2 adds 23 fields for a total of 94 tray fields. Startup publishes the updated system definitions with the existing overrides. Check for name conflicts with custom aliases before upgrading. An older revision of the pilot API cannot restart against the newer catalog.
- Inspect a tray and verify the snapshot revision, cross-section, load and clamp counts. Change a drawing in another session and check that stale list data cannot authorize a report. Export report opens the full view for final confirmation.

## Before rollout

1. Back up the database, project files, templates and deployed images together. Restore into an isolated test stack with separate storage, ports and credentials. Do not mount production volumes into this stack.
2. Start the pilot API against the restored database. Initialization creates the catalog tables and seeds 127 system definitions with 31 legacy aliases. The application stores no project IDs in global definitions. The first publication remains available in History.
3. On each workstation and browser origin with old settings, use New draft → Import browser settings → Back up local settings. The backup includes only the two report-specific key prefixes. Keep it private. The server cannot discover settings on other devices.
4. Inspect each legacy source. Review custom text for project-specific or confidential content. Set a distinct display name and global value. Do not promote a project-specific literal. Resolve conflicts before saving. Local values do not override the published catalog. Use Inspect a backup from another browser to review a JSON file without replacing current settings.
5. Check the actual assigned project templates, including headers and footers. Template check supports local DOCX files without uploading them. Table and image markers must occupy a standalone paragraph in the document body. Unknown markers and missing required images prevent export. Optional missing values retain *****. Document number, type, part and revision are requested only when referenced.
6. Save and validate the draft. Inspect impacted assignments and resolve blockers. Publish once. Refresh a second browser and confirm the same version. Restore a previous version as a draft if needed.

## Verification

Run the following against a disposable test database with permission to create a test schema. The script creates synthetic identities and drops only its own random schema. It requires TEST_CATALOG_DATABASE_URL. It does not initialize project data or require a running production API.

```sh
node --import tsx scripts/test-report-catalog.mjs
npm run typecheck
npx vitest run --testTimeout=60000 src/ProjectAccess.test.tsx src/pages/ProjectDetails/DetailsTab.test.tsx src/pages/TrayDetails/trayReportUtils.test.ts src/hooks/useControlPanelWindow.test.tsx server/pathfinder/drawingExports.test.ts
npm run build
```

Before promoting the pilot, verify the following in the isolated stack.

- Compare B001 in two synthetic projects at 600 mm and 300 mm. The same {{TRAYWIDTH}} must show the respective dimension. Use 650 mm occupied in the first case to check a signed deficit and a 170 mm reduction at 20% reserve.
- Open the actual generated LV, MV and Space files in Word. Inspect the document metadata, line breaks, units, embedded images, table and paragraph placement. Compare both exported images with the selected drawing.
- Check keyboard navigation, the control panel window, both themes, browser history and 100–150% zoom on the target monitors. Verify restricted roles cannot open the catalog or mutate data.
- During an export, publish a second version. A fresh export using the stale version must be rejected. Confirm that replaying a completed request creates no additional file versions.
- If the application itself must be rolled back, stop writes and restore the matching API, web, database and object-store snapshot. Keep the pilot audit history for comparison.
