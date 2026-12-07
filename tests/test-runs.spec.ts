import { test, expect } from "../lib/fixtures";
import {
  getReportSessionDock,
  getReportSessionPrompt,
} from "../pages/report-session";
import { writeFile } from "node:fs/promises";
import { setVideoLabel } from "@empiricalrun/playwright-utils/test";
import {
  expectTestRunCaseIdentity,
  verifySearchVideosAndComparison,
} from "../pages/step-comparison";
import {
  getRecentFailedTestRunForEnvironment,
  searchFailureTestName,
  goToTestRun,
  getFailedTestRunDetails,
  getTestRunWithOneFailureForEnvironment,
  getTestRunWithMultipleFailures,
  getTestRunWithMultipleFailuresForEnvironment,
  loadAllLogs,
  waitForAttemptLogMessage,
  getRunInfrastructure,
  getRunInfrastructureToggle,
  expandRunInfrastructure,
  getRunAttemptButtons,
  getRunLogsBox,
  expectRunLogsLoaded,
  openNewTestRunDialog,
  triggerTestRunAndNavigate,
  expectTestCasesCount,
  enableTestRunRowSelection,
  expectTestRunEnvironmentOverrides,
  expectTestRunHeaderStatus,
  reRunFailedTests,
  waitForLiveProgressGrid,
  waitForTestRunRows,
  showTestRunGroupByFilter,
  waitForResumableShard,
  getRunShards,
  getShardAttemptChain,
  getRunReportCases,
  getRunHeaderNotice,
} from "../pages/test-runs";
import {
  getTodaysBranchName,
  generateUniqueBranchName,
} from "../pages/branch-name";
import { deleteBranch } from "../pages/github";
import { isPreviewEnvironment } from "../pages/urls";
import {
  expectStaticTestRunWebhookConfigured,
  expectTestRunWebhook,
} from "../pages/webhooks";
import {
  navigateToAnalytics,
  filterAnalyticsEnvironment,
  searchTests,
  observeAnalyticsHistory,
  recordPendingIngestionCheck,
  claimDuePendingIngestionChecks,
  completePendingIngestionChecks,
  expectRunsInTestCaseHistory,
  ANALYTICS_INGESTION_BUDGET_MS,
} from "../pages/analytics";

// Every nested Lorem Ipsum production run executes (and fails) this case, so its
// Analytics history row is where the nested run's ingestion is checked.
const loginTestCaseName = "click login button and input dummy email";

test.describe("Test Runs Page", () => {
  test("authenticated user can directly open the test runs list", async ({
    page,
  }) => {
    test.skip(
      isPreviewEnvironment(),
      "The legacy dashboard domain is a production-only concern",
    );

    // This literal is intentional: the legacy host must be tested independently
    // of BUILD_URL and getDashboardBaseUrl().
    await page.goto("https://dash.empirical.run/lorem-ipsum/test-runs");

    await expect(page).toHaveURL(/\/lorem-ipsum\/test-runs(?:\?.*)?$/);
    await expect(
      page.getByRole("heading", { name: "Test Runs", exact: true }),
    ).toHaveText("Test Runs");

    const testRunRows = await waitForTestRunRows(page);
    const firstTestRun = testRunRows.first();
    await expect(firstTestRun).toContainText(/#\s*\d+/);
    await expect(firstTestRun).toContainText(
      /Passed|Failed|Partial|Queued|In progress|Cancell?ed|Error/i,
    );

    await expect(page.getByText(/^(Sign in|Log in)$/i)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /sign in|log in/i }),
    ).toHaveCount(0);
  });

  test("submit button is not disabled when triggering test run", async ({
    page,
  }) => {
    // Navigate to test runs page and open the New Test Run dialog
    await openNewTestRunDialog(page);

    // Verify that the "Trigger Test Run" button is not disabled
    const triggerButton = page.getByRole("button", {
      name: "Trigger Test Run",
    });
    await expect(triggerButton).toBeVisible();
    await expect(triggerButton).not.toBeDisabled();
  });

  test("create and cancel a test run", async ({ page }) => {
    // Navigate to the app first to establish session/authentication
    await page.goto("/");

    // Use today's date-based branch name — this feeds the test-run-filters.spec.ts
    // branch-filter test which searches for runs with a date-based branch in history.
    // Only one test needs to use this; the SIGTERM test uses a unique name instead.
    const branchName = getTodaysBranchName();

    // Trigger test run via API with build info (uses authenticated session cookies)
    const response = await page.request.put("/api/test-runs", {
      headers: {
        "Content-Type": "application/json",
      },
      data: {
        project_id: Number(process.env.LOREM_IPSUM_PROJECT_ID), // lorem-ipsum project
        environment: "staging",
        build: {
          branch: branchName,
        },
      },
      timeout: 60000,
    });

    // Verify the API response is successful
    expect(response.ok()).toBeTruthy();
    const responseBody = await response.json();
    const testRunId = responseBody.data.test_run.id;
    expect(testRunId).toBeTruthy();

    // Navigate to the test run details page
    await page.goto(`/lorem-ipsum/test-runs/${testRunId}`);
    test
      .info()
      .annotations.push({ type: "Test Run URL", description: page.url() });

    // Scheduling can advance before direct navigation finishes, so either state is
    // a valid cancellable starting point for this cancellation-focused test.
    const cancellableRunStatus = page
      .getByText("Test run queued")
      .or(page.getByText("In progress"))
      .first();
    await expect(cancellableRunStatus).toBeVisible();

    // Cancel the test run
    await page.getByRole("button", { name: "Cancel run" }).nth(1).click();
    await page.getByRole("button", { name: "Cancel Run" }).click();

    // Wait for the cancellation to complete - the header shows who cancelled the run
    await expect(
      getRunHeaderNotice(page, "Test run was cancelled"),
    ).toContainText(
      `Test run was cancelled by ${process.env.AUTOMATED_USER_EMAIL}`,
    );

    // Delete the branch that was internally created for this test run
    await deleteBranch(page, branchName);
  });

  test("trigger a new test run and monitor through completion", async ({
    page,
    kv,
  }) => {
    // This test triggers a nested run which may wait up to 10 minutes for runner
    // capacity and allows 5 minutes for completion. Retain overall headroom for
    // navigation and webhooks. Analytics ingestion of the nested run is checked
    // asynchronously by "analytics history shows nested runs recorded by earlier
    // monitor runs", so this test does not wait for it.
    test.setTimeout(1_860_000);

    // Set video label for main page
    setVideoLabel(page, "test-run-detail");

    // Assert the static webhook seed exists before triggering the run. This makes
    // missing seed data fail fast instead of timing out while waiting for delivery.
    await expectStaticTestRunWebhookConfigured(page);

    // Navigate to test runs page and open the New Test Run dialog
    await openNewTestRunDialog(page);

    // Select "production" environment - production env has 2 failures, which fulfills
    // test data needs for the "bulk action - create session with all failed tests" test case
    await page.getByRole("combobox", { name: "Environment" }).click();
    await page.getByRole("option", { name: "production" }).click();

    // Trigger the test run on production environment and navigate to its page
    const testRunId = await triggerTestRunAndNavigate(page);

    // Wait for and assert it shows queued or in progress status
    await expect(page.getByText(/Test run (queued|in progress)/)).toBeVisible({
      timeout: 120000,
    });

    // The static webhook seed for prod/preview should receive lifecycle events
    // for the same run this test already triggers.
    await expectTestRunWebhook("test_run.queued", testRunId);

    // Once results start streaming, the page should replace the generic
    // in-progress placeholder with the live progress grid. Keep this focused on
    // the real-time grid experience instead of coupling to exact seed counts.
    const liveProgressGrid = page
      .getByTestId("test-run-progress-grid")
      .or(page.getByTestId("test-run-live-progress-grid"))
      .first();
    const liveProgressCell = page
      .getByTestId("test-run-progress-cell")
      .or(page.getByTestId("test-run-live-progress-cell"))
      .first();
    const liveProgressRanCount = page
      .getByTestId("test-run-progress-ran-count")
      .or(page.getByTestId("test-run-live-progress-ran-count"))
      .first();
    const inProgressStatus = page
      .locator("text=Test run on production")
      .locator("..")
      .getByText(/In progress/i);

    await waitForLiveProgressGrid(page, liveProgressGrid);
    await expect(inProgressStatus).toBeVisible();
    await expect(
      liveProgressGrid.getByText("Progress", { exact: true }),
    ).toBeVisible();
    await expect(liveProgressCell).toBeVisible();
    await expect(liveProgressCell).toHaveAttribute(
      "data-status",
      /passed|failed|skipped|pending/,
    );
    await expect(liveProgressRanCount).toContainText(/\d+\s*\/\s*\d+\s*ran/);

    await expectTestRunWebhook("test_run.started", testRunId);

    // Wait for run to complete and show failed status - wait up to 5 mins
    // The "Failed" badge appears in the header when tests complete
    await expect(
      page
        .locator("text=Test run on production")
        .locator("..")
        .getByText("Failed"),
    ).toBeVisible({ timeout: 300000 }); // 5 minutes timeout

    // The run has completed: record it so a later flash run verifies it reached
    // Analytics once the ingestion budget has passed.
    await recordPendingIngestionCheck(kv, testRunId);

    // Inactive filters are opt-in on the new toolbar. Exercise Group by's
    // show/hide toggle before selecting the original failing-line grouping.
    await showTestRunGroupByFilter(page);
    await page.getByRole("combobox").filter({ hasText: "None" }).click();
    await page.getByRole("option", { name: "Failing line" }).click();
    await expect(page).toHaveURL(/group_by=failing_line/);

    // Assert that the failing line grouping is visible
    await expect(
      page.getByRole("combobox").filter({ hasText: "Failing line" }),
    ).toBeVisible();

    // Assert that the actual failing line code is visible in the error details
    await expect(
      page.getByText("searchPage", { exact: false }).first(),
    ).toBeVisible();
    await expect(
      page.getByText(".not.toBeVisible()", { exact: false }).first(),
    ).toBeVisible();

    // Capture the exact selected test from its real report link before navigation.
    const failedSearchLink = page.getByRole("link", {
      name: searchFailureTestName,
      exact: true,
    });
    const failedSearchTarget = new URL(
      (await failedSearchLink.getAttribute("href"))!,
      page.url(),
    );
    const failedSearchId = failedSearchTarget.searchParams.get("test_id")!;
    await failedSearchLink.click();

    // The app preserves group_by before test_id. Parse run/test identity rather
    // than requiring a particular query order, and retain the chosen grouping.
    await expectTestRunCaseIdentity(page, testRunId, failedSearchId);
    await expect(page).toHaveURL(
      (url) => url.searchParams.get("group_by") === "failing_line",
    );
    await verifySearchVideosAndComparison(page);

    // Test trace functionality from detailed page
    const detailedTracePagePromise = page.waitForEvent("popup");
    await page.getByRole("link", { name: "View trace" }).click();
    const detailedTracePage = await detailedTracePagePromise;
    setVideoLabel(detailedTracePage, "trace-viewer-2");
    await expect(detailedTracePage.url()).toContain("trace");
  });

  test("analytics history shows nested runs recorded by earlier monitor runs", async ({
    page,
    kv,
  }) => {
    // Producer: "trigger a new test run and monitor through completion" records
    // each completed nested production run in KV. Check every recorded run that
    // completed more than the ingestion budget ago; fresher ones (usually this
    // flash run's own) are left for the next run. Claims survive retries of this
    // test and entries are deleted only once they pass, so a missing run is
    // reported by exactly one flash run.
    const claimed = await claimDuePendingIngestionChecks(kv);
    test.skip(
      claimed.length === 0,
      `No nested run recorded more than ${ANALYTICS_INGESTION_BUDGET_MS / 60_000} minutes ago`,
    );
    const dueChecks = claimed.map(({ value }) => value);
    test.info().annotations.push({
      type: "Analytics ingestion checked runs",
      description: dueChecks
        .map(
          ({ runId, completedAt }) =>
            `#${runId} (completed ${Math.round((Date.now() - completedAt) / 60_000)} min ago)`,
        )
        .join(", "),
    });

    const history = observeAnalyticsHistory(page);
    await navigateToAnalytics(page);
    await filterAnalyticsEnvironment(page, "production");
    await searchTests(page, "login");
    await expect(
      page.getByText(loginTestCaseName, { exact: true }),
    ).toBeVisible();

    await expectRunsInTestCaseHistory(page, {
      runIds: dueChecks.map(({ runId }) => runId),
      testCaseName: loginTestCaseName,
      history,
    });
    await completePendingIngestionChecks(kv, claimed);
  });

  test("test run detail sidebar shows completed run status, summary, and active failed test", async ({
    page,
  }) => {
    setVideoLabel(page, "test-run-detail-sidebar");

    // Use a completed production run with multiple failures so the detail sidebar has
    // more than one failed test to choose from. This keeps the test deterministic
    // while covering the completed-run state and failed-test selection behavior.
    await page.goto("/");
    const { testRunId, testRun, failureCount } =
      await getTestRunWithMultipleFailuresForEnvironment(
        page,
        "production",
        2,
        { requireSkipped: true },
      );

    await goToTestRun(page, testRunId);
    test
      .info()
      .annotations.push({ type: "Test Run URL", description: page.url() });
    await expect(
      page.getByRole("heading", { name: "Test run on production" }),
    ).toBeVisible();
    await expect(
      page.getByText("Failed", { exact: true }).first(),
    ).toBeVisible();

    const failedTestLinks = page.locator('table tbody a[href*="test_id="]');
    await expect(failedTestLinks.first()).toBeVisible();
    await expect(failedTestLinks).toHaveCount(failureCount);

    // Open the first failed test to switch from the table view into the detailed
    // report layout, which includes the inner sidebar listing failed tests.
    await failedTestLinks.first().click();
    await expect(page).toHaveURL(/test_id=/);

    // Run identity is in the header, not a concatenated title: the polished
    // layout separates "Test run on <environment>" and "#<id>". Require one
    // matching inner sidebar, retaining production's title/metadata ordering.
    const runIdentity = page.getByText(
      new RegExp(`^(?:Test run )?#${testRunId}$`),
    );
    const detailSidebar = page.locator('[data-slot="sidebar"]').filter({
      has: page
        .locator('[data-slot="sidebar-header"]')
        .filter({ has: runIdentity }),
    });
    await expect(detailSidebar).toHaveCount(1);
    const sidebarHeader = detailSidebar.locator('[data-slot="sidebar-header"]');
    await expect(sidebarHeader).toBeVisible();

    // Exact run identity, fixture environment and completed-run status badge.
    expect(testRun.environment_name).toBe("production");
    await expect(
      sidebarHeader.getByText(
        new RegExp(`^(?:Test run #${testRunId}|Test run on production)$`),
      ),
    ).toBeVisible();
    await expect(
      sidebarHeader.getByText(/^(?:production|Test run on production)$/),
    ).toBeVisible();
    await expect(
      sidebarHeader.getByText("Failed", { exact: true }),
    ).toBeVisible();

    // Summary: completed test count and failed count. The compact sidebar summary
    // omits skipped-test totals and zero-value counts (for example "0 flaky").
    const snoozedCount = Number(
      testRun.snoozed_count ?? testRun.snoozed_failed_count ?? 0,
    );
    expect(snoozedCount).toBe(0);

    const completedTestCount = Number(testRun.total_count);
    const summaryLine = sidebarHeader
      .locator("div")
      .filter({
        hasText: new RegExp(
          `${completedTestCount}\\s+tests.*${failureCount}\\s+failed`,
        ),
      })
      .first();
    await expect(summaryLine).toBeVisible();
    await expect(summaryLine).toContainText(`${completedTestCount} tests`);
    await expect(summaryLine).toContainText(`${failureCount} failed`);
    await expect(summaryLine).not.toContainText(/snoozed/i);

    if (Number(testRun.flaky_count) > 0) {
      await expect(summaryLine).toContainText(`${testRun.flaky_count} flaky`);
    } else {
      await expect(summaryLine).not.toContainText(/flaky/i);
    }

    // Clicking another failed test in the sidebar should open that detail view and
    // mark the selected sidebar item as active.
    const sidebarFailedTestLinks = detailSidebar.locator('a[href*="test_id="]');
    await expect(sidebarFailedTestLinks).toHaveCount(failureCount);
    const secondFailedTestLink = sidebarFailedTestLinks.nth(1);
    const secondFailedTestName = (
      await secondFailedTestLink.textContent()
    )?.trim();
    const secondFailedTestHref =
      await secondFailedTestLink.getAttribute("href");
    expect(secondFailedTestName).toBeTruthy();
    expect(secondFailedTestHref).toContain("test_id=");

    const secondTestId = new URL(
      secondFailedTestHref!,
      page.url(),
    ).searchParams.get("test_id");
    expect(secondTestId).toBeTruthy();
    await secondFailedTestLink.click();
    await expectTestRunCaseIdentity(page, testRunId, secondTestId!);
    await expect(
      detailSidebar.locator('a[data-active="true"][href*="test_id="]'),
    ).toHaveText(secondFailedTestName!);
    await expect(
      page
        .locator("#inner-sidebar-detail")
        .getByText(secondFailedTestName!, { exact: true }),
    ).toBeVisible();
  });

  test("customize env vars for a test run", async ({ page }) => {
    setVideoLabel(page, "env-vars-override");

    // Navigate to test runs page and open the New Test Run dialog
    await openNewTestRunDialog(page);

    // Add a test run override for BASE_URL using the new UI
    await page.getByRole("button", { name: "Edit" }).click();

    // Clear the textarea and set the BASE_URL override to example.com
    // This causes the search test to fail because example.com has no lorem ipsum content
    const envVarsTextarea = page.getByRole("textbox", { name: /KEY=value/ });
    await envVarsTextarea.clear();
    await envVarsTextarea.fill("BASE_URL=https://example.com");

    // Save the override
    await page.getByRole("button", { name: "Save" }).click();

    // Trigger the test run and navigate to its page
    const testRunId = await triggerTestRunAndNavigate(page);

    // Wait for and assert it shows queued or in progress status
    await expect(page.getByText(/Test run (queued|in progress)/)).toBeVisible({
      timeout: 120000,
    });

    // Wait for run to complete and show Failed status - wait up to 5 mins
    // The header shows "Test run on <env>" with a Failed badge next to it
    await expect(
      page
        .getByText(/Test run on /i)
        .locator("..")
        .getByText("Failed"),
    ).toBeVisible({ timeout: 300000 });

    // Details also counts metadata, concurrency and the Private runner group.
    // Verify our single override itself, not the unrelated aggregate count.
    await expectTestRunEnvironmentOverrides(page, testRunId, [
      { name: "BASE_URL", value: "https://example.com" },
    ]);
    const details = page.getByRole("button", { name: /^Details\s*\(\d+\)/ });
    await expect(details).toContainText("BASE_URL=https://example.com");
    await details.click();
    await expect(details).toHaveAttribute("aria-expanded", "true");
    // Details is a plain disclosure button (no accordion region), so scope to
    // the expanded "Environment variable overrides" group instead.
    const overridesGroup = page
      .getByText("Environment variable overrides", { exact: true })
      .locator("..");
    const overrideName = overridesGroup.getByText("BASE_URL", { exact: true });
    await expect(overrideName).toHaveCount(1);
    await expect(overrideName).toBeVisible();
    await expect(overrideName.locator("..")).toContainText(
      "https://example.com",
    );

    // The status filter combobox now defaults to the status of the first incoming
    // test (which may be Passed), so it is not guaranteed to show "Failed". Apply the
    // "failed" status filter via the URL to deterministically list only failing tests.
    const runUrl = new URL(page.url());
    runUrl.searchParams.set("status", "failed");
    await page.goto(runUrl.toString());
    await expect(
      page.getByRole("combobox").filter({ hasText: "Failed" }),
    ).toBeVisible();
    const failures = await getFailedTestRunDetails(page, testRunId);
    expect(failures).toHaveLength(3);
    await expectTestCasesCount(page, 3, {
      testRunId,
      testCaseIds: failures.map((failure: any) => failure.pw_test_id),
    });

    // Assert the names of the failing tests - these tests fail because example.com
    // does not have the lorem ipsum content
    await expect(
      page.getByRole("link", { name: "search for auth shows only 1 card" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", {
        name: "click login button and input dummy email",
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", {
        name: "search for database shows only 1 card, then open scenario and card disappears",
      }),
    ).toBeVisible();
  });

  test("show not found when accessing another project's test run", async ({
    page,
  }) => {
    test.skip(
      process.env.TEST_RUN_ENVIRONMENT === "preview",
      "Skipping in preview environment",
    );

    // Navigate to a test run from a different project (quizizz instead of lorem-ipsum)
    await page.goto("/quizizz/test-runs/999999999?status=failed&group_by=none");

    // Verify that the page shows a not found error (app returns 404 instead of 401 to avoid leaking info about other projects)
    await expect(
      page.getByText("Page not found", { exact: true }),
    ).toBeVisible();
  });

  test("show test run not found for non-existent project", async ({ page }) => {
    // Navigate to a test run with a non-existent project slug
    await page.goto(
      "/lorem-ipsum/test-runs/999999999?status=failed&group_by=none",
    );

    // Verify that the page shows a not found error
    await expect(
      page.getByText("Test run not found", { exact: false }),
    ).toBeVisible();

    // Verify that the API endpoint also returns 404 for a non-existent test run.
    const response = await page.request.get(
      "/api/test-runs/999999999?project_id=1",
    );
    expect(response.status()).toBe(404);
  });

  test("Trigger test run for invalid env shows error", async ({ page }) => {
    // Navigate to test runs page and open the New Test Run dialog
    await openNewTestRunDialog(page);

    // Select the "env-no-match-projects" environment from the dropdown
    await page.getByRole("combobox", { name: "Environment" }).click();
    await page.getByRole("option", { name: "env-no-match-projects" }).click();

    // Trigger the test run and navigate to its page
    await triggerTestRunAndNavigate(page);

    // Wait for the specific no-matching-tests error instead of a generic shard error.
    const emptySelectionNotice = getRunHeaderNotice(
      page,
      "The run's selection (tags or test case ids) matched no tests",
    );
    await expect(emptySelectionNotice).toBeVisible({ timeout: 300000 });
    await expect(emptySelectionNotice).toContainText(
      "No tests matched the tags or test case ids this run asked for",
    );

    // The only shard errored, so the Infrastructure section expands on its own
    // and opens that shard's logs without any click.
    await expect(getRunInfrastructureToggle(page)).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    const erroredShard = getRunAttemptButtons(page, "1/1");
    await expect(erroredShard).toHaveCount(1);
    await expect(erroredShard).toHaveAttribute("data-state", "error");
    await expect(erroredShard).toHaveAttribute("aria-pressed", "true");
    const shardLogsTitle = /Shard 1\/1 · empty_selection/;
    await expectRunLogsLoaded(page, shardLogsTitle);

    // Wait for the expected event to finish ingesting, loading all pages.
    await waitForAttemptLogMessage(
      page,
      erroredShard,
      shardLogsTitle,
      "No projects found",
    );
  });

  test("test run with merge conflict", async ({ page }) => {
    // This test verifies that triggering a test run with a branch that has merge conflicts
    // results in an appropriate error message being displayed to the user

    // Navigate to test runs page
    await page.goto("/");
    await page.getByRole("link", { name: "Test Runs" }).click();

    // Intercept the UI's request and trigger a pull request from the conflicting branch.
    await page.route("**/api/test-runs", async (route) => {
      if (route.request().method() === "PUT") {
        // Get the original request body
        const originalBody = route.request().postDataJSON();

        const modifiedBody = {
          ...originalBody,
          // A PR trigger selects the test branch named by `head`, merged into the
          // project default branch, which produces the conflict.
          trigger: {
            event: "pull_request",
            pull_request: { head: "feat/merge-conflict", base: "main" },
          },
        };

        // Continue with the modified request
        await route.continue({
          postData: JSON.stringify(modifiedBody),
          headers: {
            ...route.request().headers(),
            "Content-Type": "application/json",
          },
        });
      } else {
        await route.continue();
      }
    });

    // Click "New Test Run" button to open the trigger dialog
    await page.getByRole("button", { name: "New Test Run" }).click();

    // Set up network interception to capture the test run creation response
    const testRunCreationPromise = page.waitForResponse(
      (response) =>
        response.url().includes("/api/test-runs") &&
        response.request().method() === "PUT",
      // The merge-conflict trigger answers only after the merge attempt, which
      // normally takes 24-30s, so 30s left no headroom.
      { timeout: 60000 },
    );

    // Trigger the test run via UI (which will be intercepted and modified)
    await page.getByRole("button", { name: "Trigger Test Run" }).click();

    // HTTP success must still record a strict trigger failure, not start execution.
    const response = await testRunCreationPromise;
    expect(response.status()).toBe(200);
    const responseBody = await response.json();
    expect(responseBody.data.trigger.success).toBe(false);
    expect(responseBody.data.test_run).toMatchObject({
      state: "error",
      error_code: "merge_conflict",
    });
    const testRunId = responseBody?.data?.test_run?.id;
    expect(testRunId).toBeTruthy();

    // The UI opens the recorded errored run instead of showing the old toast.
    await expect(page).toHaveURL(
      new RegExp(`/lorem-ipsum/test-runs/${testRunId}(?:\\?|$)`),
    );
    test
      .info()
      .annotations.push({ type: "Test Run URL", description: page.url() });

    // Assert that the run header shows the "Merge conflict detected" notice
    const mergeConflictNotice = getRunHeaderNotice(
      page,
      "Merge conflict detected",
    );
    await expect(mergeConflictNotice).toBeVisible({ timeout: 60000 });
    await expect(mergeConflictNotice).toContainText(
      "The test branch could not be merged with its base branch, so no tests ran.",
    );
  });

  test("playwright html report works", async ({ page }) => {
    // Set video label for main page
    setVideoLabel(page, "test-run-page");

    // Navigate to the app first to establish session/authentication
    await page.goto("/");

    // This report flow requires the search scenario, not an arbitrary staging failure.
    const { testRunId } = await getRecentFailedTestRunForEnvironment(
      page,
      "staging",
      {
        excludeExampleCom: true,
        requiredFailedTestName: searchFailureTestName,
      },
    );

    // Navigate to the test run page
    await goToTestRun(page, testRunId);

    // Wait for the test run page to load
    await expect(
      page.getByText("Failed", { exact: false }).first(),
    ).toBeVisible();

    // The run-detail UI no longer exposes an "All tests" external-report link.
    // Navigate through the debug route, which redirects to the Playwright HTML report.
    const reportPage = await page.context().newPage();
    setVideoLabel(reportPage, "playwright-html-report");
    const projectSlug = new URL(page.url()).pathname.split("/")[1];
    await reportPage.goto(`/${projectSlug}/test-runs/${testRunId}/debug/html`);

    // Verify playwright html report opens (URL should contain index.html)
    await expect(reportPage).toHaveURL(/index\.html/);

    // Wait for the report page to load
    await reportPage.waitForLoadState("networkidle");

    // Click on a failed test that has "search" in the name
    await reportPage.getByRole("link", { name: "search.spec.ts:18" }).click();

    // Wait for the test details page to load
    await expect(
      reportPage.getByText("search for database shows only 1 card"),
    ).toBeVisible();

    // Verify "Errors" section is visible (error context)
    await expect(reportPage.getByText("Errors")).toBeVisible();

    // Verify error message is displayed
    await expect(
      reportPage.getByText("expect(locator).not.toBeVisible() failed"),
    ).toBeVisible();

    // Verify "View Trace" link/button is present
    const viewTraceButton = reportPage.getByRole("link", {
      name: "View Trace",
    });
    await expect(viewTraceButton).toBeVisible();

    // Verify trace link has correct href attribute (contains 'trace')
    await expect(viewTraceButton).toHaveAttribute("href", /trace/);

    // Verify "Screenshots" section is visible
    await expect(
      reportPage.getByRole("button", { name: "Screenshots" }),
    ).toBeVisible();

    // Verify screenshot images are present and accessible
    const screenshotCount = await reportPage.locator("img").count();
    expect(screenshotCount).toBeGreaterThan(0);

    // Test screenshot link - verify it is visible and URL is accessible
    const screenshotLink = reportPage
      .getByRole("link", { name: "screenshot" })
      .first();
    await expect(screenshotLink).toBeVisible();
    const screenshotUrl = await screenshotLink.getAttribute("href");
    expect(screenshotUrl).toBeTruthy();

    // Verify screenshot URL returns 200 status (file exists and is accessible)
    const screenshotResponse = await reportPage.request.get(screenshotUrl!);
    expect(screenshotResponse.status()).toBe(200);

    // Test error-context link - verify it is visible and URL is accessible
    const errorContextLink = reportPage.getByRole("link", {
      name: "error-context",
    });
    await expect(errorContextLink).toBeVisible();
    const errorContextUrl = await errorContextLink.getAttribute("href");
    expect(errorContextUrl).toBeTruthy();

    // Verify error-context URL returns 200 status
    const errorContextResponse = await reportPage.request.get(errorContextUrl!);
    expect(errorContextResponse.status()).toBe(200);

    // Test video link - verify it is visible and URL is accessible
    const videoLink = reportPage
      .getByRole("link", { name: /^video: / })
      .first();
    await expect(videoLink).toBeVisible();
    const videoUrl = await videoLink.getAttribute("href");
    expect(videoUrl).toBeTruthy();

    // Verify video URL returns 200 status
    const videoResponse = await reportPage.request.get(videoUrl!);
    expect(videoResponse.status()).toBe(200);

    // Verify "Test Steps" section is visible (this shows the execution flow)
    await expect(
      reportPage.getByRole("button", { name: "Test Steps" }),
    ).toBeVisible();

    // Click on View Trace to verify it works (it navigates in the same tab)
    await viewTraceButton.click();

    // Verify trace viewer loads with correct URL
    await expect(reportPage).toHaveURL(/trace/);

    // Verify trace actually loaded successfully (not showing an error)
    // If trace fails to load, it shows "Could not load trace" error
    await expect(
      reportPage.getByText("Could not load trace"),
    ).not.toBeVisible();

    // Verify trace viewer interface is loaded properly with action list visible
    await expect(
      reportPage
        .getByText("Before Hooks")
        .or(reportPage.getByText("Navigate to"))
        .first(),
    ).toBeVisible();
  });

  test("playwright html report requires sign-in when opened directly", async ({
    page,
    browser,
  }) => {
    test.skip(
      !isPreviewEnvironment(),
      "Report sign-in enforcement is only rolled out on preview builds",
    );

    await page.goto("/");
    const { testRunId } = await getRecentFailedTestRunForEnvironment(
      page,
      "staging",
      { excludeExampleCom: true },
    );
    await goToTestRun(page, testRunId);
    const projectSlug = new URL(page.url()).pathname.split("/")[1];

    // Resolve the report URL (reports-<env>.empirical.run/.../index.html)
    // through the debug route, which redirects to the hosted HTML report.
    const resolverPage = await page.context().newPage();
    await resolverPage.goto(
      `/${projectSlug}/test-runs/${testRunId}/debug/html`,
    );
    await expect(resolverPage).toHaveURL(
      /^https:\/\/reports-[a-z0-9-]+\.empirical\.run\/.+\/index\.html$/,
    );
    const reportUrl = resolverPage.url();
    test
      .info()
      .annotations.push({ type: "Report URL", description: reportUrl });
    await resolverPage.close();

    // A logged-in browser can open the report URL directly.
    const signedInReportPage = await page.context().newPage();
    setVideoLabel(signedInReportPage, "signed-in-report");
    const signedInResponse = await signedInReportPage.goto(reportUrl);
    expect(signedInResponse?.status()).toBe(200);
    await expect(signedInReportPage).toHaveURL(reportUrl);
    await expect(
      signedInReportPage.getByText("Sign in to view this file"),
    ).toHaveCount(0);
    await expect(
      signedInReportPage.getByRole("link", { name: /\.spec\.ts:\d+/ }).first(),
    ).toBeVisible();

    // A fresh browser context without the dashboard session is refused.
    const anonymousContext = await browser.newContext();
    const anonymousPage = await anonymousContext.newPage();
    setVideoLabel(anonymousPage, "anonymous-report");
    const anonymousResponse = await anonymousPage.goto(reportUrl);
    expect(anonymousResponse?.status()).toBe(401);
    await expect(
      anonymousPage.getByText("Sign in to view this file"),
    ).toBeVisible();
    await expect(
      anonymousPage.getByRole("link", { name: /\.spec\.ts:\d+/ }),
    ).toHaveCount(0);
    await anonymousContext.close();
  });

  test("trigger new test run with sharding and monitor completion", async ({
    page,
  }) => {
    // Set video label for main page
    setVideoLabel(page, "test-run-sharding");

    // Navigate to test runs page and open the New Test Run dialog
    await openNewTestRunDialog(page);

    // Select "staging" environment explicitly to ensure the test run happens on staging
    await page.getByRole("combobox", { name: "Environment" }).click();
    await page.getByRole("option", { name: "staging" }).click();

    // Trigger a two-shard run via the API-supported request field and navigate to its page
    const testRunId = await triggerTestRunAndNavigate(page, { shards: 2 });

    // Wait for and assert it shows queued or in progress status
    await expect(page.getByText(/Test run (queued|in progress)/)).toBeVisible({
      timeout: 120000,
    });

    // Wait for run to complete - wait up to 7.5 mins (based on successful run timing)
    // The status badge (Failed/Passed/Partial) appears in the header when tests complete
    await expectTestRunHeaderStatus(
      page,
      testRunId,
      "staging",
      /^\s*(Failed|Passed|Partial)\s*$/,
      { timeout: 450000 },
    );

    // Reload the page to get the latest shard status
    await page.reload();

    // Verify this same run's accessible header and persisted terminal status.
    await expectTestRunHeaderStatus(
      page,
      testRunId,
      "staging",
      /^\s*(Failed|Passed|Partial)\s*$/,
    );

    // No shard errored, so Infrastructure starts collapsed with no logs open.
    await expect(getRunLogsBox(page)).toBeHidden();
    await expect(getRunInfrastructureToggle(page)).toContainText("2 shards");
    await expandRunInfrastructure(page);

    // One lane per shard plus the shared setup/merge row, each with a single
    // attempt, and every attempt ended (none queued, running or errored).
    const setupAttempt = getRunAttemptButtons(page, "Setup");
    const shardOneAttempt = getRunAttemptButtons(page, "1/2");
    const shardTwoAttempt = getRunAttemptButtons(page, "2/2");
    const mergeAttempt = getRunAttemptButtons(page, "Merge");
    for (const attempt of [
      setupAttempt,
      shardOneAttempt,
      shardTwoAttempt,
      mergeAttempt,
    ]) {
      await expect(attempt).toHaveCount(1);
      await expect(attempt).toHaveAttribute("data-state", "ended");
    }
    await expect(
      getRunInfrastructure(page).getByTestId("run-shard-attempt"),
    ).toHaveCount(4);

    // Open each shard's logs from its lane
    await shardOneAttempt.click();
    await expect(shardOneAttempt).toHaveAttribute("aria-pressed", "true");
    await expectRunLogsLoaded(page, "Shard 1/2");

    await shardTwoAttempt.click();
    await expect(shardTwoAttempt).toHaveAttribute("aria-pressed", "true");
    await expect(shardOneAttempt).toHaveAttribute("aria-pressed", "false");
    await expectRunLogsLoaded(page, "Shard 2/2");

    // Merge job logs mention the shard reports that were merged
    await mergeAttempt.click();
    const mergeLogs = await expectRunLogsLoaded(page, /^Merge/);
    await loadAllLogs(mergeLogs);
    await expect(mergeLogs.getByText(/Shard 0/).first()).toBeVisible();

    // Closing the logs returns to the lanes view
    await mergeLogs.getByRole("button", { name: "Close logs" }).click();
    await expect(getRunLogsBox(page)).toBeHidden();
    await expect(mergeAttempt).toHaveAttribute("aria-pressed", "false");
  });

  test("re-run only failed tests works correctly", async ({ page }) => {
    // Set video label for main page
    setVideoLabel(page, "rerun-failed-tests");

    // Navigate to the app first to establish session/authentication
    await page.goto("/");

    // Rerun a failure on the persistent staging branch, not an isolated snooze
    // fixture whose throwaway branch may already have been deleted.
    const { testRunId } = await getTestRunWithOneFailureForEnvironment(
      page,
      "staging",
      "staging",
    );

    // Navigate to the test run
    await goToTestRun(page, testRunId);

    // Wait for this source run's own failed header, not another Failed label.
    await expectTestRunHeaderStatus(page, testRunId, "staging", "Failed");

    const sourceFailures = await getFailedTestRunDetails(page, testRunId);
    expect(sourceFailures).toHaveLength(1);
    // Re-run the failed tests and retain the independently returned new identity.
    const rerunId = await reRunFailedTests(page, testRunId);

    // Preserve the existing five-minute terminal-status budget.
    await expectTestRunHeaderStatus(page, rerunId, "staging", "Failed", {
      timeout: 300000,
    });

    // Reload the page to ensure UI is fully updated
    await page.reload();

    // Verify this exact rerun's accessible header and persisted failed status.
    await expectTestRunHeaderStatus(page, rerunId, "staging", "Failed");

    // Assert that only 1 test was run (the failed one).
    await expectTestCasesCount(page, 1, {
      testRunId: rerunId,
      testCaseIds: [sourceFailures[0].pw_test_id],
    });

    // Assert the same rerun still failed after inspecting its case count.
    await expectTestRunHeaderStatus(page, rerunId, "staging", "Failed");
  });

  test("bulk action - create session with all failed tests", async ({
    page,
  }) => {
    // Navigate to the app first to establish session/authentication
    await page.goto("/");

    // Use helper to get a test run with multiple failures
    // Note: Not using staging-specific version as staging doesn't always have multiple failures
    const { testRunId, failureCount } = await getTestRunWithMultipleFailures(
      page,
      2,
    );

    // Navigate to the test run
    await goToTestRun(page, testRunId);

    // Wait for the test run page to load
    await expect(
      page.getByText("Failed", { exact: false }).first(),
    ).toBeVisible();

    // Row checkboxes are behind Filters → Actions → Select
    await enableTestRunRowSelection(page);

    // Click on the "Select all rows" checkbox to select all tests
    await page.getByRole("checkbox", { name: "Select all rows" }).click();

    // Verify checkboxes are selected
    await expect(
      page.getByRole("checkbox", { name: "Select all rows" }),
    ).toBeChecked();

    // Wait for the action bar to appear (shows "N tests selected")
    await expect(page.getByText(/\d+ test(s)? selected/)).toBeVisible();

    // Keep this explicit bulk-action scenario: the canonical header entrypoint
    // attaches only the current report URL, not the individually selected tests.
    // Move it to the header once selected-test attachment context is supported.
    const actionBar = page
      .locator("text=/\\d+ test(s)? selected/")
      .locator("..");
    await actionBar.getByRole("button", { name: "New Session" }).click();

    // Report entrypoints now open the floating session dock.
    const dialog = getReportSessionDock(page);
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByText("New session", { exact: true }),
    ).toBeVisible();

    // The selected failed tests are rendered as attachment pills above the prompt editor.
    // Each pill is a <span> whose `title` attribute is the report URL, which carries the
    // Playwright `test_id` query param identifying the failed test case.
    const attachments = dialog.locator('span[title*="test_id="]');
    await expect(attachments.first()).toBeVisible();

    // Collect the report URL from each attachment pill
    const attachmentUrls = await attachments.evaluateAll((els) =>
      els.map((el) => el.getAttribute("title") ?? ""),
    );

    // Assert that there is an attachment per selected failed test carrying a report URL
    expect(attachmentUrls.length).toBeGreaterThanOrEqual(failureCount);
    for (const url of attachmentUrls) {
      expect(url).toContain("https://");
      expect(url).toContain("test-runs");
      expect(url).toContain("test_id=");
    }

    // Verify each attachment has a unique test_id parameter (different failed test cases)
    const uniqueTestIds = new Set(
      attachmentUrls.map((url) => url.match(/test_id=([^\s"'&]+)/)?.[1] ?? url),
    );
    expect(uniqueTestIds.size).toBeGreaterThan(1);

    // Verify the prompt editor is editable - type new text
    const promptTextarea = getReportSessionPrompt(page);
    await expect(promptTextarea).toBeVisible();
    await promptTextarea.click();
    await promptTextarea.fill(
      "This is a test edit to verify editor is editable",
    );

    // Verify the editor now contains the edited text
    await expect(promptTextarea).toHaveValue(
      "This is a test edit to verify editor is editable",
    );
    await expect(
      dialog.getByRole("button", { name: "Start", exact: true }),
    ).toBeEnabled();
  });

  test("trigger a test run, send SIGTERM while in progress, and verify interrupted state", async ({
    page,
  }) => {
    // Set video label for the page
    setVideoLabel(page, "sigterm-interrupt");

    // Navigate to the app first to establish session/authentication
    await page.goto("/");

    // Generate a unique branch name to avoid collision with other parallel tests
    const branchName = generateUniqueBranchName("sigterm-test");

    // Trigger a test run via API with build info (uses authenticated session cookies)
    const response = await page.request.put("/api/test-runs", {
      headers: {
        "Content-Type": "application/json",
      },
      data: {
        project_id: Number(process.env.LOREM_IPSUM_PROJECT_ID), // lorem-ipsum project
        environment: "staging",
        build: {
          branch: branchName,
        },
      },
      timeout: 60000,
    });

    // Verify the API response is successful
    expect(response.ok()).toBeTruthy();
    const responseBody = await response.json();
    const testRunId = responseBody.data.test_run.id;
    expect(testRunId).toBeTruthy();

    // Navigate to the test run details page and keep it open for status assertions
    await page.goto(`/lorem-ipsum/test-runs/${testRunId}`);
    test
      .info()
      .annotations.push({ type: "Test Run URL", description: page.url() });

    // The empty-list "Test run in progress" message disappears as soon as cases
    // arrive. The run header's status remains live throughout execution.
    const runHeader = page
      .getByRole("heading", {
        name: `Test run on staging #${testRunId}`,
        exact: true,
      })
      .locator("..");
    await expect(runHeader.locator('[data-slot="badge"]')).toHaveText(
      "In progress",
      {
        timeout: 180000,
      },
    );

    // Open the SIGTERM debug page in a separate tab so the test run page stays open
    const sigtermPage = await page.context().newPage();
    setVideoLabel(sigtermPage, "sigterm-trigger");
    await sigtermPage.goto(`/lorem-ipsum/test-runs/${testRunId}/debug/sigterm`);
    await sigtermPage.getByRole("button", { name: "Send SIGTERM" }).click();
    await sigtermPage.close();

    // After SIGTERM, the run no longer shows "Interrupted" - it now completes gracefully and
    // shows the "Re-run" button once it reaches a terminal state (same behavior as sharded SIGTERM)
    await expect(page.getByRole("button", { name: "Re-run" })).toBeVisible({
      timeout: 450000,
    });

    // Delete the branch that was internally created for this test run
    await deleteBranch(page, branchName);
  });

  test("trigger a sharded test run, send SIGTERM to one shard while in progress, and verify interrupted state", async ({
    page,
  }) => {
    // Set video label for the page
    setVideoLabel(page, "sigterm-sharded-interrupt");

    // Navigate to test runs page and open the New Test Run dialog
    await openNewTestRunDialog(page);

    // Select "staging" environment
    await page.getByRole("combobox", { name: "Environment" }).click();
    await page.getByRole("option", { name: "staging" }).click();

    // Force deterministic test failures so the terminal run status does not depend
    // on whether the staging suite's incidental failures are currently snoozed.
    await page.getByRole("button", { name: "Edit" }).click();
    const envVarsTextarea = page.getByRole("textbox", { name: /KEY=value/ });
    await envVarsTextarea.clear();
    await envVarsTextarea.fill("BASE_URL=https://example.com");
    await page.getByRole("button", { name: "Save" }).click();

    // Trigger a two-shard run via the API-supported request field and navigate to its page
    const testRunId = await triggerTestRunAndNavigate(page, { shards: 2 });

    // The empty-list "Test run in progress" message disappears as soon as cases
    // arrive. The run header's status remains live throughout shard execution.
    const runHeader = page
      .getByRole("heading", {
        name: `Test run on staging #${testRunId}`,
        exact: true,
      })
      .locator("..");
    await expect(runHeader.locator('[data-slot="badge"]')).toHaveText(
      "In progress",
      {
        timeout: 180000,
      },
    );

    // Open the SIGTERM debug page in a separate tab so the test run page stays open for assertions
    const sigtermPage = await page.context().newPage();
    setVideoLabel(sigtermPage, "sigterm-sharded-trigger");
    await sigtermPage.goto(`/lorem-ipsum/test-runs/${testRunId}/debug/sigterm`);

    // Do not interrupt setup: require an actual passed case in this same shard,
    // plus unfinished work, so the resume has completed tests to exclude.
    const { shard: interruptedShard, completedIds } =
      await waitForResumableShard(page, testRunId);
    await sigtermPage
      .getByTestId(`sigterm-run_test-${interruptedShard.shard_index}`)
      .click();

    // Verify the SIGTERM was sent successfully
    await expect(
      sigtermPage.getByText("Successfully sent StopTask command."),
    ).toBeVisible();
    await sigtermPage.close();

    // Prove that the selected worker was interrupted and a replacement resumed
    // from that exact shard, rather than merely observing a completed sibling.
    await expect
      .poll(
        async () => {
          const shards = await getRunShards(page, testRunId);
          return shards.find((shard) => shard.id === interruptedShard.id);
        },
        { timeout: 180000 },
      )
      .toMatchObject({
        state: "interrupted",
        error_code: "worker_interrupted",
      });
    await expect
      .poll(
        async () => {
          const shards = await getRunShards(page, testRunId);
          return shards.some(
            (shard) =>
              shard.job_type === "run_test" &&
              shard.resume_from === interruptedShard.shard_index,
          );
        },
        { timeout: 180000 },
      )
      .toBe(true);

    // Wait for the run to complete - after SIGTERM to one shard, the remaining shards
    // finish normally and the overall run ends with a completed state (shows "Re-run" button)
    // Longer timeout since the other shard still needs to complete, then merge reports runs
    await expect(page.getByRole("button", { name: "Re-run" })).toBeVisible({
      timeout: 450000,
    });
    // Verify the run shows "Failed" status badge (not "Interrupted") once completed.
    await expect(
      page
        .locator("text=Test run on staging")
        .locator("..")
        .getByText("Failed"),
    ).toBeVisible();
    await expect(page.getByText("Interrupted")).not.toBeVisible();

    // Reload the page to get the latest shard statuses
    await page.reload();
    await expect(page.getByRole("button", { name: "Re-run" })).toBeVisible();
    await expect(
      page
        .locator("text=Test run on staging")
        .locator("..")
        .getByText("Failed"),
    ).toBeVisible();
    await expect(page.getByText("Interrupted")).not.toBeVisible();

    // Playwright salts IDs when the same case is rerun in a resumed shard.
    // Compare canonical 41-character IDs without deduping the report itself.
    const finalCases = await getRunReportCases(page, testRunId);
    const finalShards = await getRunShards(page, testRunId);
    const resumeEvidencePath = test.info().outputPath("sigterm-resume.json");
    await writeFile(
      resumeEvidencePath,
      JSON.stringify(
        {
          testRunId,
          interruptedShard,
          completedIdsBeforeSigterm: completedIds,
          finalShards,
          finalCases: finalCases.map(
            ({ pw_test_id, shard_index, status, is_retrying, nesting }) => ({
              pw_test_id,
              shard_index,
              status,
              is_retrying,
              nesting,
            }),
          ),
        },
        null,
        2,
      ),
    );
    await test.info().attach("SIGTERM resume evidence", {
      path: resumeEvidencePath,
      contentType: "application/json",
    });
    for (const completedId of completedIds) {
      const occurrences = finalCases.filter(
        (testCase) =>
          testCase.pw_test_id?.slice(0, 41) === completedId.slice(0, 41),
      );
      expect(
        occurrences,
        `Completed case ${completedId} must not rerun on resume`,
      ).toHaveLength(1);
    }

    // Infrastructure folds each resumed replacement into its original shard's
    // lane. Hosted shards run on spot capacity, so besides our SIGTERM any
    // attempt (in either lane) may be reclaimed and resumed independently.
    // Derive each lane's expected attempt states from the shards API and
    // require the UI to match them exactly.
    const originalShards = finalShards.filter(
      (shard) => shard.job_type === "run_test" && shard.resume_from === null,
    );
    expect(originalShards.map((shard) => shard.shard_index).sort()).toEqual([
      1, 2,
    ]);
    const targetOrigin = originalShards.find(
      (shard) => shard.id === interruptedShard.id,
    );
    expect(targetOrigin, "SIGTERM'd shard is an original lane").toBeTruthy();
    const otherOrigin = originalShards.find(
      (shard) => shard.id !== interruptedShard.id,
    )!;
    const targetChain = getShardAttemptChain(finalShards, targetOrigin!);
    const otherChain = getShardAttemptChain(finalShards, otherOrigin);

    // The SIGTERM'd lane starts with our interrupted attempt, is resumed at
    // least once, and ends with a completed replacement.
    expect(targetChain.length).toBeGreaterThanOrEqual(2);
    expect(targetChain[0]).toMatchObject({
      state: "interrupted",
      error_code: "worker_interrupted",
    });
    expect(targetChain[targetChain.length - 1].state).toBe("ended");
    // The other lane also finishes normally (possibly after a spot reclaim).
    expect(otherChain[otherChain.length - 1].state).toBe("ended");
    if (otherChain.length > 1 || targetChain.length > 2) {
      test.info().annotations.push({
        type: "Spot reclaim",
        description: `Extra worker_interrupted attempts not caused by the test: ${JSON.stringify(
          [...targetChain.slice(1), ...otherChain]
            .filter((shard) => shard.state === "interrupted")
            .map((shard) => shard.shard_index),
        )}`,
      });
    }

    await expandRunInfrastructure(page);
    const laneLabel = `${interruptedShard.shard_index}/2`;
    const otherLaneLabel = `${otherOrigin.shard_index}/2`;
    const laneAttempts = getRunAttemptButtons(page, laneLabel);
    const otherLaneAttempts = getRunAttemptButtons(page, otherLaneLabel);
    for (const [attempts, chain] of [
      [laneAttempts, targetChain],
      [otherLaneAttempts, otherChain],
    ] as const) {
      await expect(attempts).toHaveCount(chain.length);
      for (const [index, shard] of chain.entries()) {
        await expect(attempts.nth(index)).toHaveAttribute(
          "data-state",
          shard.state,
        );
      }
    }
    // No interrupted attempts appear beyond those the shards API reports.
    await expect(
      getRunInfrastructure(page)
        .getByTestId("run-shard-attempt")
        .and(page.locator('[data-state="interrupted"]')),
    ).toHaveCount(
      [...targetChain, ...otherChain].filter(
        (shard) => shard.state === "interrupted",
      ).length,
    );
    const interruptedAttempt = laneAttempts.nth(0);

    // The interrupted attempt's own logs show the graceful SIGTERM shutdown.
    const interruptedTitle = new RegExp(
      `Shard ${laneLabel.replace("/", "\\/")} · attempt 1 · worker_interrupted`,
    );
    await interruptedAttempt.click();
    await expectRunLogsLoaded(page, interruptedTitle);
    await waitForAttemptLogMessage(
      page,
      interruptedAttempt,
      interruptedTitle,
      "[SIGTERM] Received SIGTERM signal",
    );

    // The replacement attempt has its own logs.
    await laneAttempts.nth(1).click();
    await expectRunLogsLoaded(page, `Shard ${laneLabel} · attempt 2`);
  });
});
