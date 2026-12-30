import * as Schema from "effect/Schema";
import { ForwardCompatibleArray, IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const MAX_SAVED_PROMPTS_PER_SCOPE = 200;
export const MAX_SAVED_PROMPT_TITLE_LENGTH = 120;
export const MAX_SAVED_PROMPT_SLUG_LENGTH = 64;
export const MAX_SAVED_PROMPT_CONTENT_LENGTH = 60_000;

export const SAVED_PROMPT_SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

export const SavedPromptScope = Schema.Literals(["global", "project"]);
export type SavedPromptScope = typeof SavedPromptScope.Type;

export const SavedPromptSlug = TrimmedNonEmptyString.check(
  Schema.isMaxLength(MAX_SAVED_PROMPT_SLUG_LENGTH),
  Schema.isPattern(SAVED_PROMPT_SLUG_PATTERN),
);
export type SavedPromptSlug = typeof SavedPromptSlug.Type;

export const SavedPrompt = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_SAVED_PROMPT_TITLE_LENGTH)),
  /** Optional short handle for `:slug` quick-insert in the composer. */
  slug: Schema.optionalKey(SavedPromptSlug),
  content: Schema.String.check(
    Schema.isNonEmpty(),
    Schema.isMaxLength(MAX_SAVED_PROMPT_CONTENT_LENGTH),
  ),
  pinned: Schema.optionalKey(Schema.Boolean),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SavedPrompt = typeof SavedPrompt.Type;

/** Drops invalid/future entries alone so a hand edit or downgrade never wipes settings. */
export const SavedPrompts = ForwardCompatibleArray(SavedPrompt).check(
  Schema.isMaxLength(MAX_SAVED_PROMPTS_PER_SCOPE),
);
export type SavedPrompts = typeof SavedPrompts.Type;
