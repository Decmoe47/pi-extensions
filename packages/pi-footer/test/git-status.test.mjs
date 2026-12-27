import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { getGitStatus, invalidateGitBranch, invalidateGitStatus } from "../git-status.ts";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function initRepo(parent, name, branch) {
  const dir = join(parent, name);
  execFileSync("git", ["init", "-q", "-b", branch, dir]);
  return dir;
}

test("queries git in the session cwd and keeps Pi's branch when queries fail", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-footer-git-"));
  try {
    const repoA = initRepo(root, "repo-a", "feature-a");
    const repoB = initRepo(root, "repo-b", "feature-b");
    writeFileSync(join(repoA, "untracked.txt"), "hello\n");

    invalidateGitBranch();
    invalidateGitStatus();
    let status = getGitStatus(null, repoA);
    for (let i = 0; i < 100 && status.branch !== "feature-a"; i++) {
      await delay(20);
      status = getGitStatus(null, repoA);
    }
    assert.equal(status.branch, "feature-a");

    for (let i = 0; i < 100 && status.untracked !== 1; i++) {
      await delay(20);
      status = getGitStatus(null, repoA);
    }
    assert.equal(status.untracked, 1);

    invalidateGitBranch();
    invalidateGitStatus();
    status = getGitStatus(null, repoB);
    for (let i = 0; i < 100 && status.branch !== "feature-b"; i++) {
      await delay(20);
      status = getGitStatus(null, repoB);
    }
    assert.equal(status.branch, "feature-b");

    const missingDir = join(root, "does-not-exist");
    invalidateGitBranch();
    const fallback = getGitStatus("pi-provided-branch", missingDir);
    assert.equal(fallback.branch, "pi-provided-branch");
    await delay(100);
    assert.equal(getGitStatus("pi-provided-branch", missingDir).branch, "pi-provided-branch");
  } finally {
    await delay(100);
    rmSync(root, { recursive: true, force: true });
  }
});
