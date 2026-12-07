import { APIResponse, Page } from "@playwright/test";
import { getDashboardBaseUrl } from "./urls";

/**
 * Shape of a request forwarded through the GitHub proxy endpoint.
 */
interface GithubProxyRequest {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  url: string;
  body?: unknown;
}

/**
 * Sends a request to GitHub through the dashboard's `/api/github/proxy` endpoint.
 *
 * All GitHub helpers in this file talk to GitHub via this proxy (which injects
 * auth server-side), so this centralizes the shared POST boilerplate: base URL
 * resolution, JSON headers, and wrapping the desired method/url/body in the
 * proxy envelope. Callers get back the raw APIResponse and decide how to handle
 * status codes (some tolerate 404/422).
 *
 * @param page         The Playwright page object
 * @param proxyRequest The GitHub method/url (and optional body) to forward
 * @param buildUrl     The build URL (defaults to the configured dashboard base URL)
 * @returns The raw APIResponse from the proxy endpoint
 */
async function githubProxyRequest(
  page: Page,
  proxyRequest: GithubProxyRequest,
  buildUrl?: string,
): Promise<APIResponse> {
  const baseUrl = buildUrl || getDashboardBaseUrl();

  return page.request.post(`${baseUrl}/api/github/proxy`, {
    headers: {
      "Content-Type": "application/json",
    },
    data: proxyRequest,
  });
}

/**
 * Gets the SHA of a branch from GitHub
 * @param page The Playwright page object
 * @param branchName The name of the branch
 * @param buildUrl The build URL (defaults to the configured dashboard base URL)
 * @returns The SHA of the branch
 */
export async function getBranchSha(
  page: Page,
  branchName: string,
  buildUrl?: string,
): Promise<string> {
  const response = await githubProxyRequest(
    page,
    {
      method: "GET",
      url: `/repos/empirical-run/lorem-ipsum-tests/branches/${branchName}`,
    },
    buildUrl,
  );

  if (!response.ok()) {
    throw new Error(`Failed to get branch ${branchName}: ${response.status()}`);
  }

  const branchData = await response.json();
  return branchData.commit.sha;
}

/**
 * Creates a new branch on GitHub
 * @param page The Playwright page object
 * @param branchName The name of the new branch to create
 * @param fromSha The SHA to create the branch from
 * @param buildUrl The build URL (defaults to the configured dashboard base URL)
 */
export async function createBranch(
  page: Page,
  branchName: string,
  fromSha: string,
  buildUrl?: string,
): Promise<void> {
  const response = await githubProxyRequest(
    page,
    {
      method: "POST",
      url: "/repos/empirical-run/lorem-ipsum-tests/git/refs",
      body: {
        ref: `refs/heads/${branchName}`,
        sha: fromSha,
      },
    },
    buildUrl,
  );

  if (!response.ok()) {
    throw new Error(
      `Failed to create branch ${branchName}: ${response.status()}`,
    );
  }
}

/**
 * Deletes a branch on GitHub
 * @param page The Playwright page object
 * @param branchName The name of the branch to delete
 * @param buildUrl The build URL (defaults to the configured dashboard base URL)
 */
export async function deleteBranch(
  page: Page,
  branchName: string,
  buildUrl?: string,
): Promise<void> {
  const response = await githubProxyRequest(
    page,
    {
      method: "DELETE",
      url: `/repos/empirical-run/lorem-ipsum-tests/git/refs/heads/${branchName}`,
    },
    buildUrl,
  );

  // 404 and 422 both mean the ref no longer exists (e.g. auto-deleted after the test run
  // completed, or the backend never provisioned it) — treat as success.
  // GitHub returns 422 "Reference does not exist" on DELETE in some cases instead of 404.
  if (
    !response.ok() &&
    response.status() !== 404 &&
    response.status() !== 422
  ) {
    throw new Error(
      `Failed to delete branch ${branchName}: ${response.status()}`,
    );
  }
}

/**
 * Minimal shape of the pull request fields the tests rely on.
 */
export interface PullRequestSummary {
  number: number;
  title: string;
}

/**
 * Gets the most recent open pull request in the repo.
 * Lists open PRs sorted by creation time (newest first) and returns the first one.
 *
 * @param page The Playwright page object
 * @param buildUrl The build URL (defaults to the configured dashboard base URL)
 * @returns The most recent open PR data from GitHub, or undefined if none are open
 */
export async function getMostRecentOpenPullRequest(
  page: Page,
  buildUrl?: string,
): Promise<PullRequestSummary | undefined> {
  const response = await githubProxyRequest(
    page,
    {
      method: "GET",
      url: `/repos/empirical-run/lorem-ipsum-tests/pulls?state=open&sort=created&direction=desc&per_page=1`,
    },
    buildUrl,
  );

  if (!response.ok()) {
    throw new Error(`Failed to list open PRs: ${response.status()}`);
  }

  const pulls = await response.json();
  return Array.isArray(pulls) ? pulls[0] : undefined;
}

/**
 * Creates a pull request on GitHub
 * @param page The Playwright page object
 * @param title The PR title
 * @param head The head branch name
 * @param base The base branch name
 * @param body The PR body/description
 * @param buildUrl The build URL (defaults to the configured dashboard base URL)
 * @returns The PR data from GitHub
 */
export async function createPullRequest(
  page: Page,
  title: string,
  head: string,
  base: string,
  body: string,
  buildUrl?: string,
): Promise<any> {
  const response = await githubProxyRequest(
    page,
    {
      method: "POST",
      url: "/repos/empirical-run/lorem-ipsum-tests/pulls",
      body: {
        title,
        head,
        base,
        body,
      },
    },
    buildUrl,
  );

  if (!response.ok()) {
    throw new Error(`Failed to create PR: ${response.status()}`);
  }

  return await response.json();
}

/**
 * Creates a new branch off the staging branch via GitHub proxy API.
 * Fetches the current SHA of staging and creates the new branch from it.
 *
 * This is a convenience helper that combines getBranchSha + createBranch for the
 * common test setup pattern where a fresh branch needs to be forked from staging.
 *
 * @param page The Playwright page object
 * @param branchName The name of the new branch to create
 */
export async function createBranchFromStaging(
  page: Page,
  branchName: string,
): Promise<void> {
  const sha = await getBranchSha(page, "staging");
  await createBranch(page, branchName, sha);
}

/**
 * Adds or removes a branch from the Lorem Ipsum project's protected branch list.
 *
 * PATCH /api/projects/:id replaces the entire protected_branches array, so read
 * the current project first and preserve every unrelated protected branch.
 *
 * @param page The Playwright page object
 * @param branchName The branch to protect or unprotect
 * @param protectedBranch Whether the branch should be protected
 */
export async function setProtectedBranch(
  page: Page,
  branchName: string,
  protectedBranch: boolean,
): Promise<void> {
  const projectId = process.env.LOREM_IPSUM_PROJECT_ID;
  if (!projectId) {
    throw new Error("LOREM_IPSUM_PROJECT_ID env var must be set");
  }

  const projectUrl = `${getDashboardBaseUrl()}/api/projects/${projectId}`;

  // The API replaces the full array and does not expose a version/ETag. Refetch
  // and retry if another parallel test updates the shared project between our
  // GET and PATCH. The settling delay catches a competing writer that started
  // from the same snapshot and PATCHed immediately after this request.
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const projectResponse = await page.request.get(projectUrl);
    if (!projectResponse.ok()) {
      throw new Error(
        `Failed to get project ${projectId}: ${projectResponse.status()} ${await projectResponse.text()}`,
      );
    }

    const projectData = await projectResponse.json();
    const currentBranches: string[] = projectData.data.protected_branches;
    let protectedBranches = currentBranches.filter(
      (protectedBranchName) => protectedBranchName !== branchName,
    );

    if (protectedBranch) {
      protectedBranches = [...protectedBranches, branchName];
    }

    const patchResponse = await page.request.patch(projectUrl, {
      data: { protected_branches: protectedBranches },
    });
    if (!patchResponse.ok()) {
      throw new Error(
        `Failed to ${protectedBranch ? "protect" : "unprotect"} branch ${branchName}: ${patchResponse.status()} ${await patchResponse.text()}`,
      );
    }

    // Production PATCH responses use `{ project: ... }`, while GET responses
    // use `{ data: ... }`. Validate both the write response and persisted state.
    const patchData = await patchResponse.json();
    const patchedBranches: string[] = patchData.project.protected_branches;
    const patchWasUpdated =
      patchedBranches.includes(branchName) === protectedBranch;
    if (!patchWasUpdated) {
      continue;
    }

    await page.waitForTimeout(500);
    const verificationResponse = await page.request.get(projectUrl);
    if (!verificationResponse.ok()) {
      throw new Error(
        `Failed to verify project ${projectId}: ${verificationResponse.status()} ${await verificationResponse.text()}`,
      );
    }

    const verificationData = await verificationResponse.json();
    const persistedBranches: string[] =
      verificationData.data.protected_branches;
    if (persistedBranches.includes(branchName) === protectedBranch) {
      return;
    }
  }

  throw new Error(
    `Project ${projectId} did not keep branch ${branchName} ${protectedBranch ? "protected" : "unprotected"} after 5 attempts`,
  );
}

/**
 * Gets PR details from GitHub
 * @param page The Playwright page object
 * @param prNumber The PR number
 * @param buildUrl The build URL (defaults to the configured dashboard base URL)
 * @returns The PR data from GitHub
 */
export async function getPullRequest(
  page: Page,
  prNumber: number,
  buildUrl?: string,
): Promise<any> {
  const response = await githubProxyRequest(
    page,
    {
      method: "GET",
      url: `/repos/empirical-run/lorem-ipsum-tests/pulls/${prNumber}`,
    },
    buildUrl,
  );

  if (!response.ok()) {
    throw new Error(`Failed to get PR ${prNumber}: ${response.status()}`);
  }

  return await response.json();
}

/**
 * Gets the base branch (base.ref) of a PR from GitHub.
 *
 * Used as a guardrail before merging a session's PR: callers can assert the PR
 * actually targets a throwaway branch and not a shared branch like staging.
 *
 * @param page The Playwright page object
 * @param prNumber The PR number
 * @param buildUrl The build URL (defaults to the configured dashboard base URL)
 * @returns The base branch name (base.ref) the PR targets
 */
export async function getPrBaseBranch(
  page: Page,
  prNumber: number,
  buildUrl?: string,
): Promise<string> {
  const response = await githubProxyRequest(
    page,
    {
      method: "GET",
      url: `/repos/empirical-run/lorem-ipsum-tests/pulls/${prNumber}`,
    },
    buildUrl,
  );

  if (!response.ok()) {
    throw new Error(`Failed to get PR ${prNumber}: ${response.status()}`);
  }

  const prData = await response.json();
  return prData.base.ref;
}

/**
 * Gets the diff/comparison between two branches
 * @param page The Playwright page object
 * @param baseBranch The base branch name
 * @param headBranch The head branch name
 * @param buildUrl The build URL (defaults to the configured dashboard base URL)
 * @returns The comparison data from GitHub
 */
export async function compareBranches(
  page: Page,
  baseBranch: string,
  headBranch: string,
  buildUrl?: string,
): Promise<any> {
  const response = await githubProxyRequest(
    page,
    {
      method: "GET",
      url: `/repos/empirical-run/lorem-ipsum-tests/compare/${baseBranch}...${headBranch}`,
    },
    buildUrl,
  );

  if (!response.ok()) {
    throw new Error(
      `Failed to compare branches ${baseBranch}...${headBranch}: ${response.status()}`,
    );
  }

  return await response.json();
}

/**
 * Merges the base branch into a PR's head branch (GitHub "Update branch").
 * The dashboard proxy refuses to merge a PR that is behind its base, so
 * fixtures that merge into a shared branch call this when another test moved
 * the base in the meantime. GitHub applies the update asynchronously (202).
 *
 * @param page The Playwright page object
 * @param pullNumber The PR number in lorem-ipsum-tests
 * @param buildUrl The build URL (defaults to the configured dashboard base URL)
 */
export async function updatePullRequestBranch(
  page: Page,
  pullNumber: number,
  buildUrl?: string,
): Promise<void> {
  const response = await githubProxyRequest(
    page,
    {
      method: "PUT",
      url: `/repos/empirical-run/lorem-ipsum-tests/pulls/${pullNumber}/update-branch`,
    },
    buildUrl,
  );
  if (!response.ok()) {
    throw new Error(
      `Failed to update PR #${pullNumber} branch: ${response.status()} - ${await response.text()}`,
    );
  }
}
