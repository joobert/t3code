import {
  deriveSavedPromptSlug,
  deriveSavedPromptTitle,
  validateSavedPromptDraft,
  type ResolvedSavedPromptScope,
  type ScopedSavedPrompt,
} from "@t3tools/client-runtime/saved-prompts";
import {
  MAX_SAVED_PROMPT_CONTENT_LENGTH,
  MAX_SAVED_PROMPT_SLUG_LENGTH,
  MAX_SAVED_PROMPT_TITLE_LENGTH,
  type SavedPromptScope,
} from "@t3tools/contracts/savedPrompt";
import { T, useGT, useMessages, Var } from "gt-react";
import { FolderIcon, GlobeIcon, InfoIcon, PinIcon, ServerIcon } from "lucide-react";
import { useId, useState } from "react";

import type { SaveSavedPromptInput } from "~/hooks/useSavedPrompts";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

export interface SavedPromptDialogInitial {
  readonly editing?: ScopedSavedPrompt | undefined;
  readonly initialTitle?: string | undefined;
  readonly initialContent?: string | undefined;
  readonly initialScope?: SavedPromptScope | undefined;
  readonly strippedNotice?: string | undefined;
}

export function SavedPromptDialog(props: {
  readonly initial: SavedPromptDialogInitial;
  readonly projectName?: string | null | undefined;
  readonly canSaveProject: boolean;
  readonly canSaveEnvironment?: boolean | undefined;
  readonly lockedScope?: ResolvedSavedPromptScope | undefined;
  readonly onSave: (draft: SaveSavedPromptInput) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const formId = useId();
  const editing = props.initial.editing;
  const showEnvironmentOption = editing?.scope === "environment";
  const defaultScope: ResolvedSavedPromptScope =
    props.lockedScope ??
    (editing?.scope === "environment"
      ? "environment"
      : editing?.scope === "project"
        ? "project"
        : editing?.scope === "global"
          ? "global"
          : props.initial.initialScope === "project" && props.canSaveProject
            ? "project"
            : props.canSaveProject && props.initial.initialScope === undefined
              ? "project"
              : "global");

  const initialContent = editing?.prompt.content ?? props.initial.initialContent ?? "";
  const initialTitle =
    editing?.prompt.title ??
    props.initial.initialTitle ??
    (initialContent.trim().length > 0 ? deriveSavedPromptTitle(initialContent) : "");

  const [title, setTitle] = useState(initialTitle);
  const [slug, setSlug] = useState(editing?.prompt.slug ?? "");
  const [slugEdited, setSlugEdited] = useState(editing !== undefined);
  const [content, setContent] = useState(initialContent);
  const [scope, setScope] = useState<ResolvedSavedPromptScope>(defaultScope);
  const [pinned, setPinned] = useState(editing?.prompt.pinned === true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const suggestedSlug =
    !slugEdited && slug.trim().length === 0 ? deriveSavedPromptSlug(title) : undefined;
  const isEditing = editing !== undefined;

  const submit = async () => {
    if (submitting) return;
    const validation = validateSavedPromptDraft(
      {
        title,
        slug: slug.trim().length > 0 ? slug : undefined,
        content,
        pinned,
      },
      m,
    );
    if (!validation.ok) {
      setError(validation.message);
      return;
    }
    setError(null);
    setSubmitting(true);
    const saved = await props.onSave({
      id: editing?.prompt.id,
      previousScope: editing?.scope as ResolvedSavedPromptScope | undefined,
      scope,
      title: validation.value.title,
      slug: validation.value.slug,
      content: validation.value.content,
      pinned: validation.value.pinned,
    });
    setSubmitting(false);
    if (saved) {
      props.onClose();
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{isEditing ? <T>Edit saved prompt</T> : <T>Save prompt</T>}</DialogTitle>
          <DialogDescription>
            <T>
              Saved prompts stay available for reuse in the stash drawer and via{" "}
              <code className="font-mono text-xs">:shortcut</code> in the composer.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-3.5"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            {props.initial.strippedNotice ? (
              <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                <InfoIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span>{props.initial.strippedNotice}</span>
              </div>
            ) : null}

            {props.lockedScope === undefined ? (
              <div className="grid gap-1.5">
                <Label htmlFor={`${formId}-scope`}>
                  <T>Scope</T>
                </Label>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <ToggleGroup
                    id={`${formId}-scope`}
                    value={[scope]}
                    onValueChange={(values) => {
                      const next = values[0] as ResolvedSavedPromptScope | undefined;
                      if (!next) return;
                      if (next === "project" && !props.canSaveProject) return;
                      if (next === "environment" && props.canSaveEnvironment === false) return;
                      setScope(next);
                    }}
                  >
                    <Toggle value="project" disabled={!props.canSaveProject}>
                      <FolderIcon className="size-3.5" aria-hidden />
                      {props.projectName ? (
                        <span className="max-w-36 truncate">{props.projectName}</span>
                      ) : (
                        <T>Project</T>
                      )}
                    </Toggle>
                    {showEnvironmentOption ? (
                      <Toggle value="environment" disabled={props.canSaveEnvironment === false}>
                        <ServerIcon className="size-3.5" aria-hidden />
                        <T>Shared</T>
                      </Toggle>
                    ) : null}
                    <Toggle value="global">
                      <GlobeIcon className="size-3.5" aria-hidden />
                      <T>Global</T>
                    </Toggle>
                  </ToggleGroup>
                  <span className="text-xs text-muted-foreground">
                    {scope === "project" ? (
                      <T>Synced with this project across devices</T>
                    ) : scope === "environment" ? (
                      <T>Shared with every project on this environment</T>
                    ) : (
                      <T>Saved on this device across all projects</T>
                    )}
                  </span>
                </div>
              </div>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor={`${formId}-title`}>
                  <T>Title</T>
                </Label>
                <Input
                  id={`${formId}-title`}
                  autoFocus
                  maxLength={MAX_SAVED_PROMPT_TITLE_LENGTH}
                  placeholder={gt`e.g. PR review checklist`}
                  value={title}
                  onChange={(event) => {
                    setTitle(event.currentTarget.value);
                    if (error) setError(null);
                  }}
                />
              </div>

              <div className="grid gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor={`${formId}-slug`}>
                    <T>Shortcut</T>
                  </Label>
                  {suggestedSlug ? (
                    <button
                      type="button"
                      className="cursor-pointer font-mono text-2xs text-muted-foreground hover:text-foreground"
                      onClick={() => {
                        setSlug(suggestedSlug);
                        setSlugEdited(true);
                      }}
                    >
                      :{suggestedSlug}
                    </button>
                  ) : (
                    <span className="text-2xs text-muted-foreground">
                      <T>Optional</T>
                    </span>
                  )}
                </div>
                <Input
                  id={`${formId}-slug`}
                  font="mono"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  maxLength={MAX_SAVED_PROMPT_SLUG_LENGTH}
                  placeholder={gt`e.g. review`}
                  value={slug}
                  onChange={(event) => {
                    setSlug(event.currentTarget.value);
                    setSlugEdited(true);
                    if (error) setError(null);
                  }}
                />
              </div>
            </div>

            <div className="grid gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={`${formId}-content`}>
                  <T>Prompt</T>
                </Label>
                <span className="text-2xs text-muted-foreground tabular-nums">
                  <T>
                    <Var>{content.length.toLocaleString()}</Var> /{" "}
                    <Var>{MAX_SAVED_PROMPT_CONTENT_LENGTH.toLocaleString()}</Var>
                  </T>
                </span>
              </div>
              <Textarea
                id={`${formId}-content`}
                rows={6}
                maxLength={MAX_SAVED_PROMPT_CONTENT_LENGTH}
                placeholder={gt`Write reusable instructions or a prompt template…`}
                value={content}
                onChange={(event) => {
                  setContent(event.currentTarget.value);
                  if (error) setError(null);
                }}
              />
            </div>

            <div className="flex items-center justify-between gap-2 pt-0.5">
              <span className="flex items-center gap-1.5">
                <PinIcon className="size-3.5 text-muted-foreground" aria-hidden />
                <Label htmlFor={`${formId}-pinned`}>
                  <T>Pin to top of saved prompts</T>
                </Label>
              </span>
              <Switch
                id={`${formId}-pinned`}
                size="sm"
                checked={pinned}
                onCheckedChange={setPinned}
              />
            </div>

            {error ? (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={props.onClose} disabled={submitting}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} disabled={submitting}>
            {isEditing ? <T>Save changes</T> : <T>Save prompt</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
