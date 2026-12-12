# Browser OMP verification policy

This checkout does not authorize a release or change GitHub settings. Until a
human approves the previous release baseline and an administrator enables the
rules below, a green local report or ordinary Actions job is not merge approval.

## Configure GitHub

An organization administrator must set up these controls before allowing OMP
upgrades to merge. Use an organization/enterprise plan that supports
[required ruleset workflows][workflows] and [team-based review][reviews].
Otherwise, do not replace the required workflow with a job-name match: a PR
can create an Actions job with that name. Keep OMP promotions blocked until
there is an independently administered check with an authenticated identity.

1. **Create and protect the policy branch.** In this repository create
   `refs/heads/omp-compat-policy` from a human-reviewed source revision. Use
   an organization-level branch ruleset targeting that branch. Require a pull
   request, at least one approval from a designated human-only repository
   reviewer team, approvals after the latest reviewable push by someone other
   than its pusher, stale approval dismissal, and conversation resolution.
   Apply the required team to `**` (every changed path), not only to a list
   that a refactor could bypass. Block direct pushes, force pushes and branch
   deletion. Leave the bypass list empty, including integrations. Agents must
   not hold reviewer accounts or credentials with ruleset/team administration.
2. **Bind the application merge gate by workflow source.** In a separate
   active organization ruleset targeting this repository's default branch and
   every release branch, require **Workflows to pass before merging**. Select
   this repository, `refs/heads/omp-compat-policy`, and workflow path
   `.github/workflows/browser-omp-compat.yml`. Do not select the application
   branch, an unprotected ref, or only the job name. The workflow requires
   the protected workflow identity from the [job context][job-context]
   before checking out its policy commit and the separate proposal `github.sha`
   (PR merge commit or merge-queue tree). Keep the same human review requirements
   and empty bypass list from step 1. Enable and require the merge queue on
   application branches so the proposed merge is checked against current base
   content before it lands. Do not target the policy branch with this workflow.
   The [rulesets API][rules-api] workflow rule uses type `workflows` with
   `parameters.workflows` containing `repository_id`, `path` and `ref`.
   Use the exact protected branch ref; the verifier rejects missing identity,
   any other repository/ref, and a workflow SHA equal to the proposal SHA.
3. **Separate credentials and submit from forks.** The reviewer team must have
   repository write permission for GitHub to count its reviews. Use individual
   human accounts. Give upgrade automation no push access to the base
   repository and accept its proposals only from a fork. This matters because
   candidate workflow files can run for same-repository PRs, and a read-only
   default token setting does not prohibit a workflow requesting more scopes.
   Disable Actions' PR creation/approval permission. Where applicable, allow
   fork PR workflows but leave sending write tokens and secrets disabled.
   Do not trust pull-request OIDC identities in cloud IAM. Never give an
   agent an administrator, bypass, release, or reviewer credential. Require
   disposable GitHub-hosted runners; do not expose a long-lived self-hosted
   runner to proposed workflows. Restrict release tags/publication
   separately to human release operators or human-approved automation.
   Apply two rulesets to the actual release tag pattern: one restricts
   creation, with bypass only for release identities; the other blocks
   updates and deletions, with no bypass. Do not share the release credential
   with review or build jobs.
4. **Prove enforcement before activating.** Pilot against a staging branch
   or repository with the same rules. Verify both `pull_request` and
   `merge_group` ran the protected workflow revision. In separate test PRs:
   add a passing same-name job while breaking an adapter; edit a candidate
   baseline and its hash; replace a candidate verifier or fixture; add an
   unresolved downgrade. None may bypass the protected gate. Try to review
   from the submitting identity, then push after a real review; the PR must
   still lack the required independent approval. Verify direct pushes are
   rejected. Run a legitimate candidate through the queue and keep the rule
   results and real-model receipt as rollout evidence. In the staging pilot,
   withhold the model and confirm a proposal cannot pass without that receipt.
   Rerun existing PRs after adding the rules.
   Verify a candidate-authored fork workflow cannot obtain write access to
   the base repository, receive a test secret, or run on a privileged runner.

The required review covers `.github/`, `compat/omp/`, `scripts/omp-compat/`,
source/build recipes, fixture dependencies and lockfiles. `**` also covers
new or moved files; candidate CODEOWNERS cannot change the ruleset policy.
Separate changes to verifier expectations from upgrade PRs; reviewers must
review a policy change as a policy change, not as a way to turn CI green.
Gate A also rejects `protected-recipe-mismatch`: the candidate's prepare
entry point and the checked CLI, Run Bun, and Rust build recipes must match
the policy checkout. Adopt revised recipes on the reviewed policy branch
before proposing an app tree that uses them. This failure is not waivable.

## Bootstrap the previous approved release

A human release operator identifies the already approved shipped release,
its upstream commit and source archive SHA-256, and the released app commit.
Review the recorded capability inventory against that released tree and
prior release evidence. If no approved release can be established, certify
one explicitly before accepting another release as its successor. Never
bootstrap from the proposed upgrade or treat the candidate inventory as
approval.

On the protected policy branch, review and merge
`scripts/omp-compat/policy/approved-release.json` with schema version `1`,
`release: {version, commit, sha256}`, the complete released `capabilities`
manifest, normalized `platformCapabilities`, and verified upstream `surface`.
Record its origin and the independent evidence in the policy PR. Save only the
lowercase hexadecimal SHA-256 of those exact JSON bytes in
`approved-release.sha256`. The digest checks integrity; protection and review
of the policy branch establish who authorized the bytes. The verifier rejects
missing, mismatched and symlinked baseline files.

The hosted build needs real static assets that the app packager reads even
when no model or Linux is exercised. If checkout lacks them, supply a human-
reviewed `build-inputs.json` next to the baseline: `{schemaVersion: 1,
assets: [{path, url, sha256}]}` with final, public HTTPS URLs (no redirects or
credentials) and immutable SHA-256 digests. Allowed paths are the three
`public/linux/{seabios.bin,vgabios.bin,buildroot-bzimage68.bin}` files and
`onnx-export/k2-horizon-0.9b-fp16/{model.onnx,tokenizer.json,tokenizer_config.json}`.
The proposed tree must also track the real
`onnx-export/k2-horizon-0.9b-int4/layout.json`; it cannot be provisioned from
outside the checkout. The build reads the staged ONNX directory read-only.
Do not substitute placeholder assets or enable downloads during a browser
fixture. A missing file or Git LFS pointer fails verification.

## Approve a weakening without bypassing a gate

The protected workflow prints the proposed merge tree hash and the approved
baseline digest. A reviewer can reproduce the Gate A issue list from the
trusted checkout using the static upgrade verifier with `--report`. A human
who did not submit the change must review the original and proposed contracts,
confirm that any removed guarantee is intentional, and approve a separate
policy PR. Its file is `authorizations/<merge-tree>.json` alongside the baseline.
Specify `schemaVersion: 1`, the exact Git `tree`, `baselineSha256`, an
`expiresAt` timestamp in UTC, a `decision` with the review reference and
reason, and the exact `issues` array of `{code, id, message}` records.
The upgrade author should submit the policy request, so GitHub's built-in
ban on approving one's own PR applies to the waiver as well. Reviewers must
not route their own proposal through a second account or the automation.

The file permits only explicitly recognized compatibility weakenings. It
cannot waive release integrity, unclassified capabilities, broken adapters,
invalid transformations, or the behavioral/browser gates. If any additional
issue exists, any issue message differs, the combined queue tree changes, or
the prior baseline changes, the authorization does not apply. For an approved
weakening, queue the exact reviewed tree on its own and reapprove a changed
tree; do not widen the matching rule. Remove the exception when consumed.

## Verify and promote

The trusted workflow performs Gate A using the protected verifier; it reads
candidate input as data. It builds the candidate in a non-root container with
no Actions credentials or Docker socket, using a verified upstream source
archive. The candidate build and app service do not mount the trusted
checkout. Static prerequisites are not release evidence. Gate B uses the
approved fixture runner and verified native package pins; the native addon
and browser compiler run in network-disabled containers. A separate
network-disabled container compiles Gate C's protected browser fixture
against the proposed modules, using the trusted lockfile's compiler. The
trusted observer injects those fixed fixture bytes and owns assertions; the
candidate server cannot substitute them. Gate C exposes the candidate
service only over a loopback relay to a sandboxed Chromium observer.
After A/B/C pass, CI runs the separate CPU-read smoke from the protected
checkout against the same built tree. It verifies the pinned model bytes,
requires a model-generated read tool call with the exact challenge result,
and requires the sandboxed browser's origin restrictions and offline cutoff.
Any failure or missing evidence fails the required workflow. On success CI
uploads a separate `browser-omp-model-smoke-<attempt>` receipt naming the
candidate tree, upstream pin, policy commit, baseline digest, and observations.

Publish only a tree covered by the successful source-bound merge-queue
run and its matching smoke receipt. Keep those records and the approver.
Before publishing or changing the policy source, stop new upgrades entering
the merge queue and drain existing entries. A human operator publishes, then
advances the approved baseline through a separate reviewed policy PR. Re-queue
affected PRs after updating the policy; prior runs are not evidence against the new
policy revision. The upgrade report and CI do not promote anything.

Local policy tests: `node --test scripts/omp-compat/policy/*.test.mjs`.
The app copy of the workflow is not authoritative; only the source-bound
ruleset result on the queued tree counts.
The hosted pilot must also establish that Chromium sandboxing works, that
pinned toolchains and app assets are available, and that the protected source
checkout is accessible to Actions. Containers and Chromium are not substitutes
for credential isolation. The candidate build needs network for dependency
retrieval; use disposable runners with no private network trust. Test inputs
cannot prove resistance to malicious code written specifically to recognize
the fixtures; independent source review is still required.

[workflows]: https://docs.github.com/en/enterprise-cloud@latest/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets#require-workflows-to-pass-before-merging
[reviews]: https://docs.github.com/en/enterprise-cloud@latest/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets#require-a-pull-request-before-merging
[rules-api]: https://docs.github.com/en/rest/orgs/rules#create-an-organization-repository-ruleset
[job-context]: https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#job-context
