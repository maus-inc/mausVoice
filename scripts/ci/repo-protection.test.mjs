import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (name) =>
  JSON.parse(
    readFileSync(new URL(`./rulesets/${name}.json`, import.meta.url), "utf8"),
  );

describe("repository protection rulesets", () => {
  it("protects both integration branches with reviews and always-running checks", () => {
    const ruleset = read("branch-protection");
    assert.equal(ruleset.enforcement, "active");
    assert.deepEqual(ruleset.conditions.ref_name.include, [
      "refs/heads/main",
      "refs/heads/0.1.6",
    ]);
    assert.deepEqual(ruleset.bypass_actors, []);

    const types = ruleset.rules.map((rule) => rule.type);
    assert.ok(types.includes("deletion"));
    assert.ok(types.includes("non_fast_forward"));

    const review = ruleset.rules.find((rule) => rule.type === "pull_request");
    assert.ok(review);
    assert.ok(review.parameters.required_approving_review_count >= 1);
    assert.equal(review.parameters.require_code_owner_review, true);
    assert.equal(review.parameters.dismiss_stale_reviews_on_push, true);
    assert.equal(review.parameters.required_review_thread_resolution, true);
    // These four carry the live ruleset's settings. A PUT replaces the whole
    // ruleset, so omitting one of them here silently resets it in GitHub.
    assert.equal(review.parameters.require_last_push_approval, true);
    assert.equal(
      review.parameters.require_extra_approval_for_unattributed_changes,
      true,
    );
    assert.deepEqual(review.parameters.allowed_merge_methods, [
      "merge",
      "squash",
      "rebase",
    ]);
    assert.deepEqual(review.parameters.dismissal_restriction, {
      enabled: false,
      allowed_actors: [],
    });
    assert.deepEqual(review.parameters.required_reviewers, []);

    const checks = ruleset.rules.find(
      (rule) => rule.type === "required_status_checks",
    );
    assert.ok(checks);
    assert.equal(checks.parameters.strict_required_status_checks_policy, true);
    assert.equal(checks.parameters.do_not_enforce_on_create, false);
    assert.deepEqual(
      checks.parameters.required_status_checks.map((check) => check.context),
      [
        "Gitleaks updater-key scan",
        "Changed-code audit",
        "Review dependency changes",
        "Full-diff coding standards review",
        "Body and visual evidence",
      ],
    );
  });

  it("protects release tags against updates and deletion", () => {
    const ruleset = read("tag-protection");
    assert.equal(ruleset.enforcement, "active");
    assert.ok(ruleset.conditions.ref_name.include.includes("refs/tags/v*"));
    assert.deepEqual(ruleset.bypass_actors, []);
    const types = ruleset.rules.map((rule) => rule.type);
    assert.ok(types.includes("deletion"));
    const update = ruleset.rules.find((rule) => rule.type === "update");
    assert.ok(
      update,
      "non_fast_forward alone lets a lightweight tag move to a descendant commit",
    );
    assert.equal(update.parameters.update_allows_fetch_and_merge, false);
  });

  it("restricts release tag creation to the release identity", () => {
    const ruleset = read("tag-creation");
    assert.equal(ruleset.enforcement, "active");
    assert.deepEqual(ruleset.conditions.ref_name.include, [
      "refs/tags/v*",
      "refs/tags/mausVoice-v*",
      "refs/tags/desktop-v*",
    ]);
    assert.deepEqual(
      ruleset.rules.map((rule) => rule.type),
      ["creation"],
    );
    assert.deepEqual(ruleset.bypass_actors, [
      { actor_id: 151057755, actor_type: "User", bypass_mode: "always" },
    ]);
  });
});
