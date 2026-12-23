import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { existsSync } from "node:fs";

const { values } = parseArgs({
  options: {
    pr: { type: "string" },
    base: { type: "string" },
    commit: { type: "string" },
    approve: { type: "boolean" },
  },
});
const repo = process.env.SHIFT_REPO;
const commit = values.commit;
const base = values.base;
const sha = /^[a-f0-9]{40}$/;
if (
  !repo ||
  !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(repo) ||
  !base ||
  !sha.test(base) ||
  !commit ||
  !sha.test(commit) ||
  base === commit
)
  throw Error(
    "Set SHIFT_REPO and supply different full --base and --commit SHAs",
  );
if (values.pr !== undefined && !/^[1-9]\d*$/.test(values.pr))
  throw Error("Invalid PR number");

// Git from a fixed install location (GIT_EXE overrides), not a PATH lookup.
const gitExe =
  [process.env.GIT_EXE, "C:\\Program Files\\Git\\cmd\\git.exe", "/usr/bin/git"].find(
    (p) => p && existsSync(p),
  ) ?? "git";
// Rebuild a string from a fixed alphabet: every character that reaches a
// path, command argument or URL comes from this constant, and anything else
// is rejected (the value has already been validated above).
function fixedChars(s: string, allowed: string): string {
  let out = "";
  for (const c of s) {
    const i = allowed.indexOf(c);
    if (i < 0) throw Error("Unexpected character");
    out += allowed.charAt(i);
  }
  return out;
}
const ALNUM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const GIT_ARG = ALNUM + "-_./:^=%+@";
const API_PATH = ALNUM + "-_./:?&=%";
function git(...args: string[]) {
  return execFileSync(gitExe, args.map((a) => fixedChars(a, GIT_ARG)), { encoding: "utf8", timeout: 60000 }).trim();
}
async function github(path: string, body?: object) {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
  };
  if (process.env.GITHUB_TOKEN)
    headers.Authorization = "Bearer " + process.env.GITHUB_TOKEN;
  const response = await fetch("https://api.github.com/repos/" + fixedChars(repo + path, API_PATH), {
    method: body ? "POST" : "GET",
    headers,
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
    redirect: "error",
  });
  if (!response.ok) throw Error("GitHub HTTP " + response.status);
  return response.json();
}

if (
  git("rev-parse", commit + "^") !== base ||
  git("rev-list", "--parents", "-n", "1", commit).split(" ").length !== 2
)
  throw Error(
    "Review exactly one non-merge commit based on the expected revision",
  );
git("diff", "--check", base, commit);
console.log(git("diff", "--stat", base, commit));
const info = await github("");
const pr = values.pr ? await github("/pulls/" + values.pr) : undefined;
const branch = pr
  ? pr.head.ref
  : "night-shift/reconcile-" + commit.slice(0, 12);
if (
  pr &&
  (pr.state !== "open" ||
    pr.head.repo?.full_name !== info.full_name ||
    branch === info.default_branch ||
    branch === pr.base.ref)
)
  throw Error("Only open, same-repository feature branches are eligible");
if (
  !pr &&
  (await github("/commits/" + encodeURIComponent(info.default_branch))).sha !==
    base
)
  throw Error("Default branch advanced. Review a rebased commit.");
git("check-ref-format", "refs/heads/" + branch);
const url = "https://github.com/" + repo + ".git";
const ref = "refs/heads/" + branch;
const current = git("ls-remote", "--heads", url, ref).split("\t")[0];
if (current !== commit && current !== (pr ? base : ""))
  throw Error("Remote branch changed. Review again.");
console.log("Target", JSON.stringify({ repo, branch, commit }));
if (!values.approve) {
  console.log(
    "Preview only. Review the commit and tests before adding --approve.",
  );
} else {
  if (!pr && !process.env.GITHUB_TOKEN)
    throw Error("GITHUB_TOKEN required to open a draft PR");
  if (current !== commit)
    git(
      "push",
      "--force-with-lease=" + ref + ":" + current,
      url,
      commit + ":" + ref,
    );
  if (pr) console.log(JSON.stringify(pr.html_url));
  else {
    const existing = await github(
      "/pulls?state=all&head=" +
        encodeURIComponent(info.owner.login + ":" + branch),
    );
    const result =
      existing.find(
        (item: { head: { sha: string } }) => item.head.sha === commit,
      ) ??
      (await github("/pulls", {
        base: info.default_branch,
        head: branch,
        draft: true,
        title: git("log", "-1", "--format=%s", commit),
        body:
          "Reviewed Night Shift proposal. Verify CI and the SonarQube gate for " +
          commit +
          " before merging.",
      }));
    console.log(JSON.stringify(result.html_url));
  }
}
