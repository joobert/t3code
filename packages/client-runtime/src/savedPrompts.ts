import {
  MAX_SAVED_PROMPTS_PER_SCOPE,
  MAX_SAVED_PROMPT_CONTENT_LENGTH,
  MAX_SAVED_PROMPT_SLUG_LENGTH,
  MAX_SAVED_PROMPT_TITLE_LENGTH,
  SAVED_PROMPT_SLUG_PATTERN,
  type SavedPrompt,
  type SavedPromptScope,
} from "@t3tools/contracts/savedPrompt";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import {
  collectComposerContextReferences,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import { graphemePrefix } from "@t3tools/shared/graphemes";
import {
  insertRankedSearchResult,
  normalizeSearchQuery,
  normalizeSearchText,
  scoreQueryMatch,
} from "@t3tools/shared/searchRanking";
import { mSource, msg, type M } from "gt-i18n";

export type ResolvedSavedPromptScope = SavedPromptScope | "environment";

export interface ScopedSavedPrompt {
  readonly prompt: SavedPrompt;
  readonly scope: ResolvedSavedPromptScope;
  readonly projectId?: ProjectId | undefined;
}

export interface SavedPromptDraft {
  readonly title: string;
  readonly slug?: string | undefined;
  readonly content: string;
  readonly pinned?: boolean | undefined;
}

export type SavedPromptValidationResult =
  | {
      readonly ok: true;
      readonly value: {
        readonly title: string;
        readonly slug: string | undefined;
        readonly content: string;
        readonly pinned: boolean;
      };
    }
  | { readonly ok: false; readonly message: string };

/** Normalizes user input into a lowercase `:slug` handle, or `undefined` when empty. */
export function normalizeSavedPromptSlug(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .trim()
    .replace(/^:+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, MAX_SAVED_PROMPT_SLUG_LENGTH);
  return cleaned.length > 0 && SAVED_PROMPT_SLUG_PATTERN.test(cleaned) ? cleaned : undefined;
}

/** Suggests a `:slug` from a title without forcing one. */
export function deriveSavedPromptSlug(title: string): string | undefined {
  return normalizeSavedPromptSlug(title);
}

/** Derives a compact title from the first non-empty line of a prompt body. */
export function deriveSavedPromptTitle(content: string, maxChars = 60): string {
  const firstLine =
    content
      .split(/\r?\n/)
      .map((line) => line.replace(/^#+\s*/, "").trim())
      .find((line) => line.length > 0) ?? "";
  if (firstLine.length <= maxChars) return firstLine;
  return `${graphemePrefix(firstLine, maxChars).trimEnd()}…`;
}

export function validateSavedPromptDraft(
  draft: SavedPromptDraft,
  resolve: M = mSource,
): SavedPromptValidationResult {
  const title = draft.title.trim();
  if (title.length === 0) {
    return { ok: false, message: resolve(msg("Give this prompt a title.")) };
  }
  if (title.length > MAX_SAVED_PROMPT_TITLE_LENGTH) {
    return {
      ok: false,
      message: resolve(
        msg`Title must be at most ${{ max: MAX_SAVED_PROMPT_TITLE_LENGTH }} characters.`,
      ),
    };
  }
  const content = draft.content.trimEnd();
  if (content.trim().length === 0) {
    return { ok: false, message: resolve(msg("Enter prompt text to save.")) };
  }
  if (content.length > MAX_SAVED_PROMPT_CONTENT_LENGTH) {
    return {
      ok: false,
      message: resolve(
        msg`Saved prompts can be at most ${{ max: MAX_SAVED_PROMPT_CONTENT_LENGTH }} characters.`,
      ),
    };
  }
  const rawSlug = draft.slug?.trim().replace(/^:+/, "") ?? "";
  let slug: string | undefined;
  if (rawSlug.length > 0) {
    const normalized = rawSlug.toLowerCase();
    if (
      normalized.length > MAX_SAVED_PROMPT_SLUG_LENGTH ||
      !SAVED_PROMPT_SLUG_PATTERN.test(normalized)
    ) {
      return {
        ok: false,
        message: resolve(
          msg("Shortcut must start with a letter or number and use only letters, numbers, - or _."),
        ),
      };
    }
    slug = normalized;
  }
  return {
    ok: true,
    value: {
      title,
      slug,
      content,
      pinned: draft.pinned === true,
    },
  };
}

export function sortSavedPrompts(prompts: ReadonlyArray<SavedPrompt>): ReadonlyArray<SavedPrompt> {
  return [...prompts].sort((left, right) => {
    const leftPinned = left.pinned === true ? 1 : 0;
    const rightPinned = right.pinned === true ? 1 : 0;
    if (leftPinned !== rightPinned) return rightPinned - leftPinned;
    if (left.updatedAt !== right.updatedAt) {
      return left.updatedAt < right.updatedAt ? 1 : -1;
    }
    return left.title.localeCompare(right.title);
  });
}

export function upsertSavedPrompt(
  list: ReadonlyArray<SavedPrompt>,
  input: {
    readonly id: string;
    readonly title: string;
    readonly slug?: string | undefined;
    readonly content: string;
    readonly pinned?: boolean | undefined;
    readonly now: string;
  },
):
  | { readonly ok: true; readonly prompts: ReadonlyArray<SavedPrompt>; readonly saved: SavedPrompt }
  | {
      readonly ok: false;
      readonly reason: "limit";
    } {
  const existing = list.find((candidate) => candidate.id === input.id);
  if (!existing && list.length >= MAX_SAVED_PROMPTS_PER_SCOPE) {
    return { ok: false, reason: "limit" };
  }
  const saved: SavedPrompt = {
    id: input.id,
    title: input.title,
    ...(input.slug ? { slug: input.slug } : {}),
    content: input.content,
    ...(input.pinned ? { pinned: true } : {}),
    createdAt: existing?.createdAt ?? input.now,
    updatedAt: input.now,
  };
  const next = existing
    ? list.map((candidate) => (candidate.id === input.id ? saved : candidate))
    : [saved, ...list];
  return { ok: true, prompts: sortSavedPrompts(next), saved };
}

export function removeSavedPrompt(
  list: ReadonlyArray<SavedPrompt>,
  promptId: string,
): ReadonlyArray<SavedPrompt> {
  return list.filter((candidate) => candidate.id !== promptId);
}

export function toggleSavedPromptPinned(
  list: ReadonlyArray<SavedPrompt>,
  promptId: string,
  now: string,
): ReadonlyArray<SavedPrompt> {
  const next = list.map((candidate) => {
    if (candidate.id !== promptId) return candidate;
    const pinned = !candidate.pinned;
    const { pinned: _removed, ...rest } = candidate;
    return {
      ...rest,
      ...(pinned ? { pinned: true } : {}),
      updatedAt: now,
    };
  });
  return sortSavedPrompts(next);
}

/**
 * Combines project, environment-shared, and client-global saved prompts in priority order:
 * current project first, then environment-shared, then client-global.
 */
export function resolveVisibleSavedPrompts(input: {
  readonly globalPrompts: ReadonlyArray<SavedPrompt>;
  readonly projectPrompts?: ReadonlyArray<SavedPrompt> | undefined;
  readonly environmentPrompts?: ReadonlyArray<SavedPrompt> | undefined;
  readonly projectId?: ProjectId | null | undefined;
}): ReadonlyArray<ScopedSavedPrompt> {
  const result: ScopedSavedPrompt[] = [];
  const seen = new Set<string>();
  const addGroup = (
    prompts: ReadonlyArray<SavedPrompt> | undefined,
    scope: ResolvedSavedPromptScope,
    projectId?: ProjectId,
  ) => {
    if (!prompts || prompts.length === 0) return;
    for (const prompt of sortSavedPrompts(prompts)) {
      if (seen.has(prompt.id)) continue;
      seen.add(prompt.id);
      result.push({
        prompt,
        scope,
        ...(projectId !== undefined ? { projectId } : {}),
      });
    }
  };

  if (input.projectId) {
    addGroup(input.projectPrompts, "project", input.projectId);
  }
  addGroup(input.environmentPrompts, "environment");
  addGroup(input.globalPrompts, "global");
  return result;
}

const SCOPE_PRIORITY: Readonly<Record<ResolvedSavedPromptScope, number>> = {
  project: 0,
  environment: 1,
  global: 2,
};

/**
 * Searches saved prompts by `:slug`, title, and body content.
 * Used both in the Stash drawer search bar and in the `:` inline composer trigger.
 */
export function searchSavedPrompts(
  prompts: ReadonlyArray<ScopedSavedPrompt>,
  rawQuery: string,
  options?: { readonly limit?: number | undefined },
): ReadonlyArray<ScopedSavedPrompt> {
  const limit = options?.limit ?? 50;
  const query = normalizeSearchText(normalizeSearchQuery(rawQuery, { trimLeadingPattern: /^:+/ }));
  if (!query) {
    return [...prompts]
      .sort((left, right) => {
        const leftPinned = left.prompt.pinned === true ? 1 : 0;
        const rightPinned = right.prompt.pinned === true ? 1 : 0;
        if (leftPinned !== rightPinned) return rightPinned - leftPinned;
        const scopeDiff = SCOPE_PRIORITY[left.scope] - SCOPE_PRIORITY[right.scope];
        if (scopeDiff !== 0) return scopeDiff;
        return left.prompt.updatedAt < right.prompt.updatedAt ? 1 : -1;
      })
      .slice(0, limit);
  }

  const ranked: Array<{ item: ScopedSavedPrompt; score: number; tieBreaker: string }> = [];
  for (const entry of prompts) {
    const slugValue = entry.prompt.slug ? normalizeSearchText(entry.prompt.slug) : "";
    const titleValue = normalizeSearchText(entry.prompt.title);
    const contentValue = normalizeSearchText(entry.prompt.content.slice(0, 600));
    const scores = [
      slugValue
        ? scoreQueryMatch({
            value: slugValue,
            query,
            exactBase: 0,
            prefixBase: 2,
            boundaryBase: 4,
            includesBase: 6,
            fuzzyBase: 90,
            boundaryMarkers: ["-", "_"],
          })
        : null,
      scoreQueryMatch({
        value: titleValue,
        query,
        exactBase: 1,
        prefixBase: 3,
        boundaryBase: 5,
        includesBase: 7,
        fuzzyBase: 100,
      }),
      scoreQueryMatch({
        value: contentValue,
        query,
        exactBase: 25,
        prefixBase: 27,
        boundaryBase: 29,
        includesBase: 31,
      }),
    ].filter((score): score is number => score !== null);

    if (scores.length === 0) continue;
    const pinBonus = entry.prompt.pinned ? -0.5 : 0;
    const scopeTie = SCOPE_PRIORITY[entry.scope] * 0.1;
    insertRankedSearchResult(
      ranked,
      {
        item: entry,
        score: Math.min(...scores) + pinBonus + scopeTie,
        tieBreaker: `${SCOPE_PRIORITY[entry.scope]}:${entry.prompt.title.toLowerCase()}`,
      },
      limit,
    );
  }

  return ranked.map((entry) => entry.item);
}

/** Single-line preview for saved prompt rows and menus. */
export function savedPromptPreview(content: string, maxChars = 90): string {
  const flat = content.trim().replace(/\s+/g, " ");
  if (flat.length <= maxChars) return flat;
  return `${graphemePrefix(flat, maxChars).trimEnd()}…`;
}

/**
 * Strips ephemeral composer inline-context chips (images, uploaded files, quotes,
 * terminal excerpts, preview annotations, thread/machine refs) when promoting a
 * temporary draft or stash to a permanent saved prompt.
 */
export function stripTransientPromptContextForSave(prompt: string): {
  readonly content: string;
  readonly strippedCount: number;
} {
  const references = collectComposerContextReferences(prompt);
  if (references.length === 0) {
    return { content: prompt.trimEnd(), strippedCount: 0 };
  }
  const cleaned = replaceComposerContextReferences(prompt, () => "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { content: cleaned, strippedCount: references.length };
}

/** Appends or inserts a saved prompt into existing composer text cleanly. */
export function appendPromptToComposer(currentPrompt: string, savedContent: string): string {
  if (savedContent.length === 0) return currentPrompt;
  if (currentPrompt.trim().length === 0) return savedContent;
  return `${currentPrompt.trimEnd()}\n\n${savedContent}`;
}

/**
 * Builds a `ServerSettingsPatch` updating a single project's saved prompts while preserving
 * all other overrides on that project (and clearing the entry if empty).
 */
export function buildProjectSavedPromptsPatch(
  serverSettings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectId: ProjectId,
  nextPrompts: ReadonlyArray<SavedPrompt>,
): ServerSettingsPatch {
  const existing = serverSettings.projectSettingsOverrides[projectId];
  if (nextPrompts.length === 0) {
    if (!existing) return {};
    const { projectSavedPrompts: _removed, ...rest } = existing;
    const hasRemaining = Object.values(rest).some((value) => value !== undefined);
    return {
      projectSettingsOverrides: {
        [projectId]: hasRemaining ? rest : null,
      },
    };
  }
  return {
    projectSettingsOverrides: {
      [projectId]: {
        ...existing,
        projectSavedPrompts: nextPrompts,
      },
    },
  };
}
