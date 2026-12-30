import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { MAX_SAVED_PROMPTS_PER_SCOPE, type SavedPrompt } from "@t3tools/contracts/savedPrompt";
import { describe, expect, it } from "vite-plus/test";

import {
  appendPromptToComposer,
  deriveSavedPromptSlug,
  deriveSavedPromptTitle,
  normalizeSavedPromptSlug,
  removeSavedPrompt,
  resolveVisibleSavedPrompts,
  searchSavedPrompts,
  stripTransientPromptContextForSave,
  toggleSavedPromptPinned,
  upsertSavedPrompt,
  validateSavedPromptDraft,
} from "./savedPrompts.ts";

const makePrompt = (overrides: Partial<SavedPrompt> = {}): SavedPrompt => ({
  id: "p1",
  title: "Code review",
  slug: "review",
  content: "Review this diff carefully for regressions.",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

describe("savedPrompts", () => {
  it("normalizes and validates slugs and drafts", () => {
    expect(normalizeSavedPromptSlug("  :Fix Tests! ")).toBe("fix-tests");
    expect(deriveSavedPromptSlug("PR Review Checklist")).toBe("pr-review-checklist");
    expect(deriveSavedPromptTitle("\n# Refactor notes\nDetails here")).toBe("Refactor notes");

    expect(validateSavedPromptDraft({ title: " ", content: "hello" }).ok).toBe(false);
    expect(validateSavedPromptDraft({ title: "Ok", content: "   " }).ok).toBe(false);
    expect(validateSavedPromptDraft({ title: "Ok", slug: "bad slug!", content: "hi" }).ok).toBe(
      false,
    );
    expect(
      validateSavedPromptDraft({
        title: "  Review  ",
        slug: ":PR_Review",
        content: "Check edge cases   ",
        pinned: true,
      }),
    ).toEqual({
      ok: true,
      value: {
        title: "Review",
        slug: "pr_review",
        content: "Check edge cases",
        pinned: true,
      },
    });
  });

  it("upserts, pins, removes, and enforces per-scope limits", () => {
    const first = upsertSavedPrompt([], {
      id: "a",
      title: "First",
      content: "Alpha",
      now: "2026-01-01T00:00:00.000Z",
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const second = upsertSavedPrompt(first.prompts, {
      id: "b",
      title: "Second",
      content: "Beta",
      now: "2026-01-02T00:00:00.000Z",
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.prompts.map((p) => p.id)).toEqual(["b", "a"]);

    const pinned = toggleSavedPromptPinned(second.prompts, "a", "2026-01-03T00:00:00.000Z");
    expect(pinned.map((p) => p.id)).toEqual(["a", "b"]);
    expect(pinned[0]?.pinned).toBe(true);

    const removed = removeSavedPrompt(pinned, "a");
    expect(removed.map((p) => p.id)).toEqual(["b"]);

    const fullList = Array.from({ length: MAX_SAVED_PROMPTS_PER_SCOPE }, (_, index) =>
      makePrompt({ id: `id-${index}`, title: `Prompt ${index}` }),
    );
    expect(
      upsertSavedPrompt(fullList, {
        id: "overflow",
        title: "Too many",
        content: "x",
        now: "2026-01-04T00:00:00.000Z",
      }),
    ).toEqual({ ok: false, reason: "limit" });
  });

  it("resolves scopes and ranks slug, title, pinned, and project prompts", () => {
    const projectId = ProjectId.make("proj-1");
    const visible = resolveVisibleSavedPrompts({
      projectId,
      projectPrompts: [
        makePrompt({
          id: "proj-rev",
          title: "Project review",
          slug: "review",
          updatedAt: "2026-01-01T00:00:00.000Z",
        }),
      ],
      globalPrompts: [
        makePrompt({
          id: "glob-rev",
          title: "Global review",
          slug: "review-global",
          updatedAt: "2026-01-05T00:00:00.000Z",
        }),
        makePrompt({
          id: "glob-pin",
          title: "Debug checklist",
          slug: "debug",
          content: "Inspect logs and stack traces.",
          pinned: true,
          updatedAt: "2026-01-02T00:00:00.000Z",
        }),
      ],
    });

    expect(searchSavedPrompts(visible, "").map((entry) => entry.prompt.id)).toEqual([
      "glob-pin",
      "proj-rev",
      "glob-rev",
    ]);
    expect(searchSavedPrompts(visible, ":review").map((entry) => entry.prompt.id)).toEqual([
      "proj-rev",
      "glob-rev",
    ]);

    const deduped = resolveVisibleSavedPrompts({
      projectId,
      projectPrompts: [makePrompt({ id: "shared-id", title: "Project copy" })],
      environmentPrompts: [makePrompt({ id: "shared-id", title: "Environment copy" })],
      globalPrompts: [makePrompt({ id: "shared-id", title: "Global copy" })],
    });
    expect(deduped).toHaveLength(1);
    expect(deduped[0]?.scope).toBe("project");
    expect(deduped[0]?.prompt.title).toBe("Project copy");
  });

  it("strips transient composer context chips when promoting a stash", () => {
    const stripped = stripTransientPromptContextForSave(
      "Fix [screenshot.png](t3-context://v1/image/img-1) please",
    );
    expect(stripped).toEqual({
      content: "Fix please",
      strippedCount: 1,
    });
    expect(appendPromptToComposer("Existing", "Added")).toBe("Existing\n\nAdded");
    expect(appendPromptToComposer("   ", "Added")).toBe("Added");
  });
});
