# Conflict log: merge of origin/main (30a40979) into origin/ari-main (5c255c10)

142 conflicted paths: 132 content (UU), 5 modify/delete where upstream deleted a file Ari modified (UD), 5 delete/modify where Ari deleted a file upstream modified (DU). App files: upstream's logic and data access ported into Ari's liquid-glass restyle unless stated.

## root

- package.json: combined — workspaces keep Ari's server, worker, shared, toolkit, app, extension, intelligence-lite plus upstream's management-agent; Ari's scripts kept (dev runs app+server, typecheck:tests, test:server:sharded, test:mutations, test:live-*); upstream's api:bundle/api:generate (app+mobile+extension)/api:live:diff, composio:smoke (.sh), version 1.1.0, new devDependencies (@copilotkit/runtime, @noble/curves) and overrides (fast-xml-parser) taken.
- bun.lock: theirs at merge time, then regenerated with `bun install` once package.json and the restored workspaces were in place.
- docker-compose.yml: ours — Ari's stack builds the server from server/Dockerfile and runs intelligence-lite, migrate, worker, spire, supervisor from source; upstream's version pulls ghcr.io/copilotkit/openbot images only (its new image-only agent services agent-claude-plan, agent-chatgpt-plan, agent-langgraph-agui, agent-langgraph-ts and the gateway-proxy settings need upstream's image server, so they were not added).
- scripts/start.sh: ours — starts Ari's source-built server/worker and intelligence-lite; upstream's version only pulls the published images (backend-images.env).
- scripts/start-restart-guard.test.ts: ours — tests Ari's start.sh (upstream's tests the image-pulling start.sh).
- .env.example: ours — documents the variables Ari's server reads (intelligence-lite defaults); upstream's version documents the image server (CopilotKit local Intelligence via CLI, ChatGPT plan harness).
- CHANGELOG.md: theirs (upstream's 1.1.x history) plus a "This fork" section at the top of Unreleased carrying Ari's intelligence-lite entry, the source-built server note and the liquid redesign / upsell removal.
- Dockerfile, server/Dockerfile, agent-computer/Dockerfile (modify/delete: Ari modified, upstream deleted): deleted in the merge commit, restored from origin/ari-main in the follow-up restore commit (Ari's stack builds them).
- app/tests/bot-setup.test.tsx, app/tests/skins-opendots-frame.test.tsx (modify/delete: Ari modified, upstream deleted in f71b0f4b because they import server/src/agents/routes): deleted in the merge commit; see the restore commit / REPORT for whether they came back.
- app/src/components/edition/business-orb.tsx, app/src/components/edition/team-features-dialog.tsx, app/src/lib/openbot-for-business.ts, app/tests/self-host-banner.test.tsx, app/tests/team-features-dialog.test.tsx (delete/modify: Ari deleted, upstream modified): kept deleted (git rm) — the removed OpenBot for Business upsell and self-host banner.

## admin

- app/src/components/admin/controls/capabilities-section.tsx: combined — Ari's grouped cards (GROUPS, CAPABILITY_ICON, exception pills, inset dialog rows, Field/Select scope picker, InlineNotice) kept; ported upstream teams: overrides count includes `teams`, Scope/scopeKey/storedAt/SCOPE_HINTS, team list query, deleted-team and legacy-group scopes ("only its rules" rows filtered), `member` role id, "Grant" for team/group, team-load error as InlineNotice with retry, "role or team" copy.
- app/src/components/admin/controls/computer-sections.tsx: combined — upstream NetworkPolicies (teams, knownNetworkScope, MISSING_TEAM titles, Add a team policy, NetworkDialog teams prop) with Ari's icons (IconBuilding/IconUsersGroup), secondary + IconPlus button, InlineNotice retry for team errors; Ari's SweepNow row and dialog styling kept.
- app/src/components/admin/controls/controls-section.tsx: ours — Ari's InlineNotice with retry (upstream only changed error copy).
- app/src/components/admin/controls/describe-capabilities.tsx: combined — Ari's StatusPill tones kept; upstream team naming imports, typed SCOPE_ICONS, "Grant" for team scope.
- app/src/components/admin/controls/model-sections.tsx: combined — Ari's loading/InlineNotice states and harness-mark usage rows; ported usageModelName/usageSourceWords into the rows.
- app/src/components/admin/controls/people-learning.tsx: ours + upstream key — Ari's SettingsError/InlineNotice; `person.personId` keys from upstream.
- app/src/components/admin/controls/recording-section.tsx: ours — Ari's InlineNotice (upstream only copy).
- app/src/components/admin/controls/sign-in-section.tsx: combined — Ari's StatusPill/CodeChip markup; upstream deprovisioning(severalOrganizations) sentence ported in.
- app/src/routes/_authed/admin/components/$name.tsx: ours — Ari's InlineNotice retry (upstream only copy; its logic changes auto-merged).
- app/src/routes/_authed/admin/components/index.tsx: ours — Ari's shimmer tiles + InlineNotice.
- app/src/routes/_authed/admin/identity-providers.tsx: combined — Ari's PrimaryButton `add`, LoadingRows, InlineNotice; upstream managedHere gating (action only when managedHere and the list is non-empty) and `registered` list.
- app/src/routes/_authed/admin/index.tsx: combined — Ari's two-column card map kept; upstream SharedComputersNotice added above it, doc comment merged.
- app/src/routes/_authed/admin/learning.tsx: combined — Ari's four-view SegmentedTabs layout, Switch, ParticipationSelect (its default choice now named by upstream's defaultWords: "Use deployment default"/"Use this organization's default"), FormActionBar, shimmers kept; ported upstream: LearningParticipation/`bots`, no withoutReviewKeys, organization container space (`own`, organizationSpace loading/error, containerName/containerIdFor/containerNameLimit, own-aware copy in section description, field description, modeSays, ContainerSetup), containerTitle in the container row, THE_DEFAULT picker value + "This organization's default" words, useBotListScope, proposalStatusWord (as a StatusPill via ProposalStatus, unknown status draws nothing), runTitle. Unused upstream participation() helper and Checkbox dropped.
- app/src/routes/_authed/admin/people.tsx: combined — Ari's initials, role Select + "More" dropdown, CodeChip INITIAL_ADMIN_EMAILS footnote kept; ported upstream owner handling (isOrganizationAdmin, owner locked, ownerHint line, "Owner ·" describe), `member` role id, organization-aware describe ("Removed from …"), INITIAL_ADMIN_EMAILS line only in the first organization, RemovePersonDialog (ui/dialog glass, InlineNotice error, liquid-button-danger) opened from "Remove access".
- app/src/routes/_authed/admin/permissions_.describe.tsx: theirs copy ("roles and teams"); teams error shown as Ari's InsetNotice.
- app/src/routes/_authed/admin/playground.tsx: combined — Ari's useConfirm delete, pane switching, cn; upstream Playground* queries/mutations from lib/components and "this organization" copy.
- app/src/routes/_authed/admin/proactive.tsx: ours — Ari's LoadingRows/InlineNotice/SegmentedTabs (upstream botId changes auto-merged).
- app/src/routes/_authed/admin/route.tsx: combined — Ari's MobileTabBarShell/MobileTabBar wrapping upstream ConnectionBanner + BotListScopeProvider.
- app/src/routes/_authed/admin/what-if.tsx: ours — Ari's InlineNotice/PageCard footer (upstream only copy).
- app/tests/learning-admin.test.tsx: combined — upstream tests/imports; Ari's select interaction ("Leave out" option, combobox); automatic-learning control queried as role "switch" (Ari's Switch) instead of checkbox.
- NOTE (not my files): app/tests/admin-people-remove.test.tsx and app/tests/admin-people-roles.test.tsx (upstream-added) fail 11/11 against Ari's People markup: they query a role "switch" 'Admin: <email>', a button 'Remove <name>', section title 'Who is here' and the INITIAL_ADMIN_EMAILS sentence as one text node. Ari's page has a role Select ('Role: <email>'), a 'More for <email>' menu with 'Remove access'/'Restore access' menuitems, and the footnote with a CodeChip. The ported logic (owner lock + hint, member role, remove dialog named 'Remove X from Y?', in-dialog refusal, first-org-only footnote) is in place; the tests need retargeting.

## bots

- app/src/components/agents/new-bot-sheet.tsx: combined — upstream's Mastra path, declaredFramework/DEFAULT_BOT_ENGINE create, capabilities from deploymentCapabilities (builtInBots/isolatedBots), appsQueryOptions (PluginServer[]) and exports (Runtime, RuntimeStep, EndpointStep, MASTRA_UNREACHABLE, OPTION_CLASSES); Ari's liquid OPTION_CLASSES (now exported, used by delegation.tsx and agent-sheet.tsx), EveryAppList shimmer/InlineError states kept (upstream's early `return null` while pending dropped in favour of Ari's shimmer).
- app/src/components/bot-profile/access.tsx: combined — upstream skills list (skillListQueryOptions/usableOnYourBots), isOrganizationAdmin and new empty-state copy ("…and skills an admin gives your team…"); Ari's InlineError-with-retry, RowsShimmer and BotEmpty kept.
- app/src/components/bot-profile/activity.tsx: combined — upstream's grouped Activity (useActivityGroups/groupActivity, tasks via TaskRow, check-ins via SettingRow, Recurring group ending on the Routines row, activitySummary counting groups, useBotActivity) replaces Ari's 3-way SegmentedTabs; drawn in Ari's idiom: PageSection per group with BotRows, BotEmpty "No activity yet", InlineError with retry (activity + tasks), RowsShimmer while loading, Ari's RowActions/Pill ActivityRow.
- app/src/components/bot-profile/profile.tsx: combined — Ari's BotHero glass card, RowsShimmer/InlineError kept; upstream's exported BotProfileHeader (used by bot-orb-one-color test) is now the orb+title+role block inside Ari's hero (Ari's 56px orb/typography).
- app/src/components/bot-profile/setup.tsx: combined — upstream "Runs on" engine row (IconCpu, OPENBOT_HARNESS_NAME) and capabilities.isolatedBots, inside Ari's BotRows.
- app/src/components/bot-profile/sharing.tsx: combined — upstream's organizations/teams logic (bot.botId, teams list, publishedTo/audienceSummary/assignmentName, team checkboxes, legacy directory groups shown not typed, teams in publish body, Select of teams/everyone for assignment, isOrganizationAdmin, "organization" copy) ported into Ari's markup: "Not published" row with PrimaryButton Publish, FormDialog for Publish/Assign, SegmentedTabs audience ("Everyone in the organization" / "People or teams"), BotRows, InlineError, empty assignment said in the Assign row ("Not assigned to anyone yet.").
- app/src/components/bots/bot-roster.tsx: combined — upstream bot.botId, useStoppedTasks in attentionSummary, hidden-section aria; Ari's InlineError and tile (Paused stays its own pill, not in the summary); dropped now-unused LoadingRows import.
- app/src/routes/_authed/_app/bot.tsx: combined — upstream getBot/organizationId/ClientError loader, StarPrompt, LiveThreadUpdates, noComputers; Ari's ConversationHeader/ConversationNotice, BotScreenState + InlineNotice retry, PACKAGED_CHAT_SKIN.
- app/src/routes/_authed/_app/bots.$agentId.index.tsx: theirs — delegates to upstream's new components/bot-profile/page.tsx (BotProfileRoutePage, used by bot-delete-stops-reads test). NOTE: Ari's BotProfileShimmer + InlineError-with-retry for the page load now need porting into page.tsx (not in my list).
- app/tests/agent-roster-error.test.tsx: ours — Ari's copy without "Try again in a moment." (Ari's InlineNotice with Try again button, matches index.tsx Ari side).
- app/tests/bot-access-apps.test.tsx: combined — upstream API v2 paths (botAppsPath/botGrantsPath helpers) with Ari's appReads counter for the retry test; Ari's retry assertion.
- app/tests/bot-access-skills.test.tsx: ours — Ari's "Try again" button assertions.
- app/tests/bot-activity-actions.test.tsx: theirs — upstream empty text ("Tasks, routines and check-ins show up here…") and waitFor import; dropped the click on Ari's removed "Completed" tab.
- app/tests/bot-page-length.test.tsx: combined — upstream grouped-sections expectations (Scheduled/Recurring headings, task-counting test); Ari's two-line title test name and RowActions Cancel check; removed clicks on the removed tabs.
- app/tests/bot-roster.test.tsx: ours — Ari's InlineError copy.
- app/tests/bot-route-default-agent.test.tsx: ours — Ari's InlineNotice copy + Try again button.
- app/tests/bot-sharing.test.tsx: combined — upstream's team/organization scenarios and request bodies, driven through Ari's markup (Publish button → "Publish Bot" FormDialog, radios "Everyone in the organization"/"People or teams", empty assignment in the Assign row, submit via form).
- app/tests/new-bot-sheet.test.tsx: combined — Ari's test name (no Business link) with upstream's async `await draw(`.

## plugins

- app/src/components/connections/add-server-page.tsx: combined — Ari's InlineNotice refusal kept; upstream's `mayGiveKey` (isOrganizationAdmin) gate for "Approve and add" ported in place of `refusal.canApprove`.
- app/src/components/learning/skill-files.tsx: combined — Ari's surface/chevron imports kept, upstream's BotMarkdown (Streamdown import dropped).
- app/src/components/manage/audit-page.tsx: combined — Ari's SegmentedTabs/Recording view, liquid toolbar and InlineNotice error kept; upstream's useMemo import (withPeopleNamed/org members, exportAuditTrail, skillListQueryOptions merged cleanly).
- app/src/components/manage/broker-directory-page.tsx: combined — Ari's PageShell/InlineNotice/LoadingRows/not-configured notice kept; data moved to upstream's appSetupQueryOptions (`setup.isError`, `setup.data.directoryAvailable` replacing `composioConfigured`), copy "Try again in a moment".
- app/src/components/manage/computers-page.tsx: combined — upstream's useNoBotComputers gating (query disabled; "No computers for Bots" PageEmpty with IconDeviceDesktopOff) and SharedComputersNotice replace Ari's 404-based isNotSetUp branch and inline shared-computer notice; Ari's retry InlineNotice, LoadingRows, avatar seeds, useConfirm-based update (no upstream Dialog), and footer kept (footer also hidden when noComputers).
- app/src/components/manage/credentials-page.tsx: ours + upstream copy — Ari's action/empty-state and InlineNotice kept; "this organization’s keys" copy ported.
- app/src/components/manage/plugin-bot-page.tsx: ours — Ari's InlineNotice error kept with upstream copy; apps/catalogue queries merged cleanly.
- app/src/components/manage/plugin-page.tsx: combined — Ari's markup kept throughout; ported upstream teams-aware describeApproval, catalogue.isPending in loader gate, retry refetches apps+catalogue, "Try again in a moment" copy, "Shared account" wording, `server.address` (was `.url`) in instance row and Server address row, `setup.data.redirectUri` (was plugins.data). AppTeamGrantsRow kept with its icon to match Ari's iconed rows.
- app/src/components/manage/plugin-tool-page.tsx: combined — Ari's layout kept; upstream appsQueryOptions/appSetupQueryOptions. Ari's parameters list removed because API v2's AppTool has no inputSchema (only the tool ref row remains).
- app/src/components/manage/plugins-list-page.tsx: combined — Ari's LoadingRows/InlineNotice/search kept; pending/error now cover upstream's catalogue read too, `servers` from appsQueryOptions.
- app/src/components/manage/skill-page.tsx: combined — Ari's SkillPageForm/useConfirm/shimmer kept; upstream skillListQueryOptions wired into pending/retry, SkillTeamGrantsRow import added for upstream's Teams row.
- app/src/components/manage/skills-page.tsx: combined — Ari's LoadingRows/InlineNotice kept, driven by upstream's skillListQueryOptions.
- app/src/components/plugins/access-requests.tsx: ours + upstream copy.
- app/src/components/plugins/account-mode-dialog.tsx: ours + upstream `describeApproval(bot.exposure, teams)`.
- app/src/components/plugins/broker-directory.tsx: combined — Ari's LogoTile/PluginLogo row with action count kept; upstream DirectoryApp shape (title/summary/id/appId), addDirectoryAppMutationOptions, directoryAppsQueryOptions, appsQueryOptions.
- app/src/components/plugins/brokered-account-row.tsx: combined — Ari's liquid imports kept, useCallback dropped (upstream removed confirmOnReturn); upstream readableRefusal + KEY_CHECK_FAILED/RECHECK_FAILED added.
- app/src/components/plugins/plugin-logo.tsx: combined — Ari's AppMark/catalogueMark/LogoTile kept; upstream's dark-mode white tile ported as exported LOGO_TILE (rounded-xs) applied to the logo img.
- app/src/components/plugins/shared-approval-fields.tsx: combined — upstream's AUDIENCES + NamedMembers teams picker, in Ari's CHOICE rows/fieldset styling.
- app/src/components/skills/edit-skill.tsx: combined — Ari's PANEL/InlineNotice retry kept, data from upstream skillListQueryOptions, upstream copy.
- app/src/components/skills/skill-tools.tsx: ours + upstream copy (appsQueryOptions merged cleanly).
- app/src/components/skills/skills-settings-page.tsx: combined — Ari's SegmentedTabs views and InlineNotice kept; upstream skills/mutations + skillListQueryOptions + Skill type; retry refetches skillList.
- app/src/components/vault/saved-logins.tsx: combined — Ari's LoadingRows/InlineNotice/useConfirm and 404 empty state kept; upstream useNoBotComputers "Saved logins aren't available" branch merged.
- app/src/routes/_authed/_app/connections.$key.tsx: combined — Ari's AccountLoading/InlineNotice/HEAD_ROW AppTile kept; loader gate waits on apps+catalogue+setup, retry refetches all three, "Shared account … Bots act as this account" copy.
- app/src/routes/_authed/_app/connections.index.tsx: combined — Ari's show filter and InlineNotice kept; upstream appReads (apps/catalogue/setup) for retry, copy, StatusPill "Shared account".
- app/src/routes/_authed/settings/components-gallery/$name.tsx: ours — Ari's retry InlineNotice.
- app/src/routes/_authed/settings/components-gallery/index.tsx: ours — Ari's GalleryLoading/InlineNotice (upstream's empty copy merged cleanly).

## routines

- app/src/components/responsibilities/goal-page.tsx: combined — import-only conflict; dropped both Streamdown (upstream switched to BotMarkdown) and LoadingRows (Ari uses RowsShimmer). Upstream's goalStatusOf/useGoalTriggers/useGoalRuns/conversationId auto-merged into Ari's markup.
- app/src/components/routines/goal-schedules.tsx: combined — Ari's InlineNotice with upstream's copy "Try again in a moment."
- app/src/components/routines/new-routine-page.tsx: theirs for the When block — upstream extracted it into <ScheduleWhen> (schedule-when.tsx, shared with the new Edit routine dialog); added missing scheduleSentence import for Ari's summary bar; organized imports. Ari's When-row layout tweaks (stacked on phone, w-full/sm:flex-1, tabular-nums time, time error under the row) now need porting into schedule-when.tsx (not my file).
- app/src/components/routines/routine-page.tsx: combined — Ari's glass page (useConfirm alert, PrimaryButton Run, StatusPill/RunPill run rows, PageEmpty, FieldError failure line) plus upstream's Edit routine row + EditRoutineDialog, useRoutineRuns, routine.conversation/botId rename, delete question via deleteQuestion(named) instead of the schedule; runStatusOf re-exported from routine-runs (RUN_STATUS lives there in Ari's layout).
- app/src/components/routines/routine-runs.tsx: combined — Ari's RunStatus/RunPill/RUN_SOURCE/shimmer list; ported upstream's runStatusOf (unknown status renders nothing, no fake "Skipped"), useRoutineRuns, channel->conversation.
- app/src/components/routines/routines-list.tsx: combined — Ari's ListRow/SegmentedTabs/InlineNotice-with-retry; took upstream's removal of the "Routines aren't running" sweep notice (nothingIsFiring/sweep/edition gone upstream, so Ari's `stalled` prop removed too), useGoalTriggers, conversation rename, copy "Try again in a moment."
- app/tests/new-routine-form.test.tsx: ours — Ari's setValue (typist + paste + Shift key), same purpose as upstream's paste-then-type helper.
- app/tests/routine-delete-returns.test.tsx: combined — upstream's name-based question "Delete “Morning leads”?" in Ari's alertdialog / "Delete Routine"; adapted upstream's new "runs never asked again" test to alertdialog/"Delete Routine".
- app/tests/routines-discovery.test.tsx: combined — Ari's embedded-list test, minus the `sweep: SWEEP` fixture (RoutinesPage has no sweep upstream); dropped the other SWEEP use too.
- app/tests/routines-merged.test.tsx: combined — Ari's alertdialog/"Delete Routine"/refusal-under-the-card flow, with upstream's name-based question "Delete “Post the standup summary.”?".

## shell

- app/src/components/app-sidebar/app-sidebar.tsx: combined — upstream's AccountMenu (account-label.tsx, with org name + tooltip), OrganizationMenuItems/New organization/switching, pointer-resting hover suppression; Ari's nav row styling (h-9 gap-2.5, footer gap-0.5, surface-selected active), Ari's menu item spacing; dropped team-features navigationRender/isNavigationLink/Empty.
- app/src/components/layout/openbot-version.tsx: combined — upstream whitespace-nowrap (never cut) + Ari's text-xs.
- app/src/components/settings/browsers/connected-browsers.tsx: ours — Ari's LoadingRows + InlineNotice with retry (upstream only changed copy "Reload"→"Try again", which Retry covers).
- app/src/components/settings/browsers/this-browser.tsx: ours — same as above.
- app/src/components/settings/devices.tsx: combined — upstream's split devicesQueryOptions/deliveriesQueryOptions, generated Delivery type, exported deliveryLine (unknown states dropped); Ari's QuietRow empties, LoadingRows, InlineNotice+retry (now one per query), useConfirm remove, state Pill (no pill for unknown state, tone map now Partial).
- app/src/components/settings/learning-review.tsx: combined — kept upstream ClientError import (stale 429 notice); dropped Switch (Ari uses GlassSwitch).
- app/src/components/settings/update-routing.tsx: ours markup (LoadingRows/InlineNotice/QuietRow) with upstream's transportsQueryOptions (reach→transports).
- app/src/components/ui/checkbox.tsx: combined — Ari's glass checkbox, with upstream's contrast fix (border-muted-foreground instead of 22% foreground edge).
- app/src/lib/navigation.ts: combined — Ari's flat NavigationItem (no team-features dialog entry), plus upstream Agents, Teams (teamOnly), isOrganizationAdmin.
- app/src/main.tsx: combined — installAppErrorReporting() first, then Ari's installSheen().
- app/src/router.tsx: combined — Ari's RoutePending + systemStates.RouteError, wrapped to report via upstream's reportAppError (falls back to ReportedErrorComponent).
- app/src/routes/__root.tsx: combined — Ari's MotionConfig + upstream ClientVersionGate around Outlet.
- app/src/routes/_authed.tsx: combined — upstream OrganizationBoundary, NewOrganizationDialog, OpenFromApp errorComponent, beforeLoad logic; TeamFeaturesDialog dropped; non-refusal errors use Ari's route error state (reported).
- app/src/routes/_authed/_app.tsx: combined — Ari's MobileTabBarShell/MobileTabBar + upstream ConnectionBanner; SelfHostBanner dropped.
- app/src/routes/_authed/_app/index.tsx: combined — upstream model picker/pickFor/toast/attachment limits/invitation redirect; Ari's InlineNotice, Button, ShimmerBar explore; copy from Ari's retry notice.
- app/src/routes/_authed/onboarding.tsx: ours — upstream's only change was copy in the removed OpenBot for Business step (kept removed).
- app/src/routes/_authed/settings/index.tsx: combined — Ari's SegmentedTabs Theme row, extended to upstream's System/Light/Dark preference (theme/setTheme); upstream StarOnGitHubSection kept; upstream ThemeRow (Select) not used.
- app/src/routes/_authed/settings/route.tsx: combined — Ari's MobileTabBarShell + upstream ConnectionBanner.
- app/src/skins/opendots/frame.tsx: combined — upstream ConnectionBanner, rail shrink-0/scroll; NavigationTarget and SelfHostBanner stay removed.
- app/src/skins/openduet/frame.tsx: combined — upstream ConnectionBanner; SelfHostBanner stays removed.
- app/src/skins/openfuse/frame.tsx: combined — upstream useWaitingCount + ConnectionBanner; SelfHostBanner stays removed.
- app/tests/app-navigation.test.tsx: combined — upstream Teams + owner-is-admin tests and CommandMenu harness; personal-edition test keeps Ari's title/expectations (no OpenBot for Business); TeamFeaturesDialog dropped.
- app/tests/devices-settings.test.tsx: combined — Ari's confirm-dialog flow with upstream's devicePath().
- app/tests/narrow-sidebar-sheet.test.tsx: combined — upstream New organization test + NewOrganizationDialog in harness; OpenBot for Business test dropped (removed upsell).
- app/tests/onboarding-route.test.tsx: combined — upstream's v2 API paths/answerBotsList; dropped localEvaluation/capabilities mocks that only served the removed business step.
- app/tests/recorder-browsers.test.tsx: ours — Ari's InlineNotice copy.
- app/tests/skin-slots.test.tsx: combined — comment only.
- app/tests/skins-openfuse.test.tsx: theirs for the activity assertion (activity.tsx resolved to upstream's Working/Done sections), PluginsPage/isNavigationLink imports dropped.

## work

- app/src/components/approvals/settings.tsx: combined — upstream "Organization" copy; Ari's focus-ring link classes.
- app/src/components/approvals/team-settings.tsx: combined — Ari's RuleForm-description empty state (no PageEmpty) with upstream "organization" copy ("No organization rules yet…", "Add an organization rule").
- app/src/components/approvals/waiting.tsx: combined — upstream RequestAnswers/share titles/hidden place for shares/heldByTask; Ari's [overflow-wrap:anywhere], deny buttons ghost. Request title made one text run (fragment) since Ari's ItemTitle wraps each string in its own span (fixes approval-words test).
- app/src/components/browser/browser-page.tsx: ours — Ari's InlineNotice with retry for the load error.
- app/src/components/browser/recording.tsx: combined — upstream's elapsed/useSecondsSince from @/lib/elapsed (dropped useEffect); Ari's PrimaryAction/TONE_TEXT imports.
- app/src/components/channels/chat-transcript.tsx: theirs + Ari's restyle re-applied (ShimmerBar restoring, MINE_BUBBLE/BOT_PROSE/INLINE_TAG, TRANSCRIPT_FADE, focus rings, liquid-card/rounded-card tiles incl. upstream's new FileTypeIcon/Download document tile and PictureFileTile). Lightbox moved upstream to attachment-view.tsx (not mine).
- app/src/components/channels/composer/attachment-strip.tsx: combined — upstream StagedPicture/FILE_TILE/FileTypeIcon/kind+size; Ari's glass-shimmer-bar placeholder, rounded-row/hairline, liquid-inset FILE_TILE (no Skeleton).
- app/src/components/channels/conversation-view.tsx: combined — upstream imports (StillWorkingError, StarPrompt, notify permission, deleteAttachment, org id); kept Ari's ComposerDrawer; dropped unused attachmentUrl.
- app/src/components/channels/delete-conversation-dialog.tsx: combined — Ari's AlertDialog confirm design; upstream useEdition + deleteConversationOutcome(edition) description.
- app/src/components/channels/group-chat.tsx: combined — upstream mine/others waiting copy + role=status, BotMarkdown, SentFileCard files; Ari's link styling and BOT_PROSE bubble.
- app/src/components/channels/subtask-step.tsx: combined — upstream ANSWERED_DIRECTLY fallback; Ari's text-warning.
- app/src/components/channels/tool-line.tsx: combined — upstream saysWhy wrapping (flex-wrap, break-words reason); Ari's items-center, no outer shimmer, no opacity-70.
- app/src/components/computer/bot-browser.tsx: theirs (two-column container-query layout) with Ari's h2 style.
- app/src/components/computer/computer-panel.tsx: combined — upstream no-computers PageEmpty + LiveComputerPanel; Ari's SegmentedTabs.
- app/src/components/computer/handoff-resume-notice.tsx: combined — upstream readControlOrGone/BOT_GONE; Ari's Button import.
- app/src/components/delivery/reaching-you.tsx: combined — upstream destinations/transports queries, Destination type, botId; Ari's BotRows/RowsShimmer/InlineError retry/BotEmpty/useConfirm disconnect/admin pill. Connect section now shows its own InlineError+retry when transports fail.
- app/src/components/desktop/desktop-return.tsx: combined — upstream status heading/line, countdown, hand-back logic; Ari's AuthShell frame and lg rounded button links.
- app/src/components/memory/memories.tsx: ours (SegmentedTabs views, row menu) with upstream formedByBotId.
- app/src/components/needs-you/board-row.tsx: combined — upstream container-query layout, folding secondary actions, data-task-state; Ari's rounded-row px-3, gap-x-2/gap-2, warning-colour icon wording.
- app/src/components/what-if/action-chips.tsx: combined — doc comment: upstream teams/organization text plus Ari's 32px pill note.
- app/src/routes/_authed/_app/channel/$channelId.tsx: combined — upstream listedChannel naming, task details pane, noComputers, connection-lost wait, conversationLoadFailure; Ari's ConversationHeader/GlassIconButton (task-details button added as tinted GlassIconButton) and InlineNotice error (retry omitted on 404).
- app/tests/computer-activity-conversation.test.tsx: theirs + Ari's speed-up mocks ported to v2 (botPath(bot) via botResponse, MY_CAPABILITIES_PATH).
- app/tests/step-rules-conversation.test.tsx: theirs + Ari's speed-up mocks ported to v2 (fixes 5s timeouts).
