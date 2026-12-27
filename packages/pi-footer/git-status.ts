import { spawn } from "node:child_process";
import type { GitStatus } from "./types.ts";

interface CachedGitStatus {
  staged: number;
  unstaged: number;
  untracked: number;
  timestamp: number;
}

interface CachedBranch {
  branch: string | null;
  timestamp: number;
}

const CACHE_TTL_MS = 1000;
const BRANCH_TTL_MS = 500;

let cachedStatus: CachedGitStatus | null = null;
let cachedBranch: CachedBranch | null = null;
let cachedCwd: string | null = null;

let pendingFetch: Promise<void> | null = null;
let pendingBranchFetch: Promise<void> | null = null;

let invalidationCounter = 0;
let branchInvalidationCounter = 0;

let isNotGitRepo = false;
let lastGitCheckTime = 0;
const RETRY_NON_GIT_MS = 30000;

let onCacheUpdate: (() => void) | null = null;

export function setGitCacheUpdateCallback(cb: (() => void) | null): void {
  onCacheUpdate = cb;
}

function parseGitStatusOutput(output: string): { staged: number; unstaged: number; untracked: number } {
  let staged = 0;
  let unstaged = 0;
  let untracked = 0;

  for (const line of output.split("\n")) {
    if (!line) continue;
    const x = line[0];
    const y = line[1];

    if (x === "?" && y === "?") {
      untracked++;
      continue;
    }

    if (x && x !== " " && x !== "?") {
      staged++;
    }

    if (y && y !== " ") {
      unstaged++;
    }
  }

  return { staged, unstaged, untracked };
}

function runGit(args: string[], cwd: string, timeoutMs = 200): Promise<string | null> {
  return new Promise((resolve) => {
    const proc = spawn("git", args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let resolved = false;

    const finish = (result: string | null) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timeoutId);
      resolve(result);
    };

    proc.stdout.on("data", (data) => {
      stdout += data.toString();
    });

    proc.on("close", (code) => {
      finish(code === 0 ? stdout.trim() : null);
    });

    proc.on("error", () => {
      finish(null);
    });

    const timeoutId = setTimeout(() => {
      proc.kill();
      finish(null);
    }, timeoutMs);
  });
}

async function fetchGitBranch(cwd: string): Promise<string | null> {
  const branch = await runGit(["branch", "--show-current"], cwd);
  if (branch === null) return null;
  if (branch) return branch;

  const sha = await runGit(["rev-parse", "--short", "HEAD"], cwd);
  return sha ? `${sha} (detached)` : "detached";
}

async function fetchGitStatus(cwd: string): Promise<{ staged: number; unstaged: number; untracked: number } | null> {
  const output = await runGit(["status", "--porcelain"], cwd, 500);
  if (output === null) return null;
  return parseGitStatusOutput(output);
}

function normalizeProviderBranch(providerBranch: string | null): string | null {
  if (typeof providerBranch !== "string") return null;
  const trimmed = providerBranch.trim();
  return trimmed ? trimmed : null;
}

function resetCwdCache(cwd: string): void {
  if (cachedCwd === cwd) return;

  cachedCwd = cwd;
  cachedStatus = null;
  cachedBranch = null;
  pendingFetch = null;
  pendingBranchFetch = null;
  invalidationCounter++;
  branchInvalidationCounter++;
  isNotGitRepo = false;
  lastGitCheckTime = 0;
}

function getCurrentBranch(providerBranch: string | null, cwd: string): string | null {
  const fallback = normalizeProviderBranch(providerBranch);
  const now = Date.now();

  if (cachedBranch && now - cachedBranch.timestamp < BRANCH_TTL_MS) {
    return cachedBranch.branch ?? fallback;
  }

  if (!pendingBranchFetch) {
    const fetchId = branchInvalidationCounter;
    const fetchPromise = fetchGitBranch(cwd).then((result) => {
      if (fetchId === branchInvalidationCounter) {
        cachedBranch = {
          branch: result,
          timestamp: Date.now(),
        };
      }
      if (pendingBranchFetch === fetchPromise) {
        pendingBranchFetch = null;
      }
      onCacheUpdate?.();
    });
    pendingBranchFetch = fetchPromise;
  }

  return cachedBranch ? (cachedBranch.branch ?? fallback) : fallback;
}

export function getGitStatus(providerBranch: string | null, cwd: string = process.cwd()): GitStatus {
  const queryCwd = cwd || process.cwd();
  resetCwdCache(queryCwd);

  const now = Date.now();
  const fallbackBranch = normalizeProviderBranch(providerBranch);

  if (isNotGitRepo && now - lastGitCheckTime < RETRY_NON_GIT_MS) {
    return {
      branch: cachedBranch ? (cachedBranch.branch ?? fallbackBranch) : fallbackBranch,
      staged: 0,
      unstaged: 0,
      untracked: 0,
    };
  }

  const branch = getCurrentBranch(providerBranch, queryCwd);

  if (cachedStatus && now - cachedStatus.timestamp < CACHE_TTL_MS) {
    return {
      branch,
      staged: cachedStatus.staged,
      unstaged: cachedStatus.unstaged,
      untracked: cachedStatus.untracked,
    };
  }

  if (!pendingFetch) {
    const fetchId = invalidationCounter;
    lastGitCheckTime = now;
    const fetchPromise = fetchGitStatus(queryCwd).then((result) => {
      if (fetchId === invalidationCounter) {
        if (result === null) {
          isNotGitRepo = true;
          cachedStatus = { staged: 0, unstaged: 0, untracked: 0, timestamp: Date.now() };
        } else {
          isNotGitRepo = false;
          cachedStatus = {
            staged: result.staged,
            unstaged: result.unstaged,
            untracked: result.untracked,
            timestamp: Date.now(),
          };
        }
      }
      if (pendingFetch === fetchPromise) {
        pendingFetch = null;
      }
      onCacheUpdate?.();
    });
    pendingFetch = fetchPromise;
  }

  if (cachedStatus) {
    return {
      branch,
      staged: cachedStatus.staged,
      unstaged: cachedStatus.unstaged,
      untracked: cachedStatus.untracked,
    };
  }

  return { branch, staged: 0, unstaged: 0, untracked: 0 };
}

export function invalidateGitStatus(): void {
  cachedStatus = null;
  invalidationCounter++;
}

export function invalidateGitBranch(): void {
  cachedBranch = null;
  branchInvalidationCounter++;
}
