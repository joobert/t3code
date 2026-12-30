import {
  removeSavedPrompt,
  savedPromptPreview,
  sortSavedPrompts,
  toggleSavedPromptPinned,
  upsertSavedPrompt,
  type ScopedSavedPrompt,
} from "@t3tools/client-runtime/saved-prompts";
import {
  MAX_SAVED_PROMPTS_PER_SCOPE,
  type SavedPrompt,
  type SavedPromptScope,
} from "@t3tools/contracts/savedPrompt";
import { T, useGT, useMessages, msg } from "gt-react";
import { BookmarkIcon, PencilIcon, PinIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState, type ReactNode } from "react";

import {
  SavedPromptDialog,
  type SavedPromptDialogInitial,
} from "~/components/chat/SavedPromptDialog";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import type { SaveSavedPromptInput } from "~/hooks/useSavedPrompts";
import { persistClientSettingsUpdate, useClientSettings } from "~/hooks/useSettings";
import { randomUUID } from "~/lib/utils";
import { markdownProseDirection } from "~/textDirection";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import {
  SettingsInertControl,
  SettingsRow,
  SettingsSection,
  useSettingsControlLock,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const selectGlobalSavedPrompts = (settings: {
  readonly savedPrompts: ReadonlyArray<SavedPrompt>;
}) => settings.savedPrompts;

function DeviceEditorLock({ children }: { readonly children: ReactNode }) {
  const { reason } = useSettingsControlLock({ devicePreference: true });
  if (reason === undefined) return children;
  return (
    <SettingsInertControl reason={reason} className="block w-full">
      {children}
    </SettingsInertControl>
  );
}

function SavedPromptList(props: {
  readonly prompts: ReadonlyArray<SavedPrompt>;
  readonly scope: ScopedSavedPrompt["scope"];
  readonly disabled?: boolean;
  readonly emptyText: string;
  readonly onAdd: () => void;
  readonly onEdit: (prompt: SavedPrompt) => void;
  readonly onTogglePin: (prompt: SavedPrompt) => void;
  readonly onDelete: (prompt: SavedPrompt) => void;
}) {
  const gt = useGT();
  const sorted = sortSavedPrompts(props.prompts);

  return (
    <div className="mt-3 space-y-2 pb-2">
      {sorted.length === 0 ? (
        <p className="text-xs text-muted-foreground">{props.emptyText}</p>
      ) : (
        <ul className="divide-y divide-border/60 rounded-lg border border-border/70">
          {sorted.map((prompt) => {
            const preview = savedPromptPreview(prompt.content, 110);
            return (
              <li
                key={prompt.id}
                className="flex items-start justify-between gap-3 px-3 py-2 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {prompt.pinned ? (
                      <PinIcon className="size-3 shrink-0 text-primary" aria-hidden />
                    ) : (
                      <BookmarkIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
                    )}
                    <span className="truncate font-medium text-foreground" dir="auto">
                      {prompt.title}
                    </span>
                    {prompt.slug ? (
                      <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
                        :{prompt.slug}
                      </span>
                    ) : null}
                  </div>
                  <p
                    className="truncate text-muted-foreground"
                    dir={markdownProseDirection(preview, { flatten: true })}
                  >
                    {preview}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost-muted"
                    disabled={props.disabled}
                    aria-label={prompt.pinned ? gt`Unpin saved prompt` : gt`Pin saved prompt`}
                    onClick={() => props.onTogglePin(prompt)}
                  >
                    <PinIcon aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost-muted"
                    disabled={props.disabled}
                    aria-label={gt`Edit saved prompt`}
                    onClick={() => props.onEdit(prompt)}
                  >
                    <PencilIcon aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost-muted"
                    disabled={props.disabled}
                    aria-label={gt`Delete saved prompt`}
                    onClick={() => props.onDelete(prompt)}
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={props.disabled}
          onClick={props.onAdd}
        >
          <PlusIcon aria-hidden />
          <T>Add prompt</T>
        </Button>
      </div>
    </div>
  );
}

function ProjectSavedPromptsRow() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const scope = useOptionalSettingsScope();
  const environmentPrompts = useScopedSettings((settings) => settings.projectSavedPrompts);
  const updateScopedSettings = useUpdateScopedSettings();
  const [dialog, setDialog] = useState<SavedPromptDialogInitial | null>(null);

  if (scope === null) return null;
  const isProjectScope = scope.scope.kind === "project" || scope.scope.kind === "checkout";
  const targetProjectId = scope.target?.projectId ?? null;
  // Project scope edits only the project's own saved prompts so environment-shared prompts stay additive.
  const prompts =
    isProjectScope && targetProjectId !== null
      ? (scope.target?.settings.projectSettingsOverrides[targetProjectId]?.projectSavedPrompts ??
        [])
      : environmentPrompts;
  const disabled = scope.connectedEnvironments.length === 0;

  const handleSave = async (draft: SaveSavedPromptInput): Promise<boolean> => {
    const now = new Date().toISOString();
    const id = draft.id ?? randomUUID();
    const upserted = upsertSavedPrompt(prompts, {
      id,
      title: draft.title,
      slug: draft.slug,
      content: draft.content,
      pinned: draft.pinned,
      now,
    });
    if (!upserted.ok) {
      toastManager.add({
        type: "warning",
        title: m(msg("Prompt limit reached")),
        description: m(
          msg`Each scope can store up to ${{ max: MAX_SAVED_PROMPTS_PER_SCOPE }} saved prompts.`,
        ),
      });
      return false;
    }
    updateScopedSettings({ projectSavedPrompts: upserted.prompts });
    return true;
  };

  return (
    <>
      <SettingsRow
        serverScoped
        settingKeys={["projectSavedPrompts"]}
        {...setting("saved-prompts-project")}
        title={isProjectScope ? gt`Project saved prompts` : gt`Shared saved prompts`}
        description={
          isProjectScope
            ? gt`Synced with ${{ label: scope.scope.label }} across desktop, web, and mobile.`
            : gt`Shared with every project on this environment across devices.`
        }
      >
        <SavedPromptList
          prompts={prompts}
          scope={isProjectScope ? "project" : "environment"}
          disabled={disabled}
          emptyText={
            isProjectScope
              ? gt`No saved prompts for this project yet.`
              : gt`No shared prompts on this environment yet.`
          }
          onAdd={() => setDialog({ initialScope: "project" })}
          onEdit={(prompt) =>
            setDialog({
              editing: { prompt, scope: isProjectScope ? "project" : "environment" },
            })
          }
          onTogglePin={(prompt) =>
            updateScopedSettings({
              projectSavedPrompts: toggleSavedPromptPinned(
                prompts,
                prompt.id,
                new Date().toISOString(),
              ),
            })
          }
          onDelete={(prompt) =>
            updateScopedSettings({
              projectSavedPrompts: removeSavedPrompt(prompts, prompt.id),
            })
          }
        />
      </SettingsRow>
      {dialog ? (
        <SavedPromptDialog
          initial={dialog}
          projectName={isProjectScope ? scope.scope.label : gt`Environment`}
          canSaveProject
          lockedScope={isProjectScope ? "project" : "environment"}
          onSave={handleSave}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </>
  );
}

export function SavedPromptsSettingsSection() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const globalPrompts = useClientSettings(selectGlobalSavedPrompts);
  const [dialog, setDialog] = useState<SavedPromptDialogInitial | null>(null);

  const handleSaveGlobal = async (draft: SaveSavedPromptInput): Promise<boolean> => {
    const now = new Date().toISOString();
    const id = draft.id ?? randomUUID();
    let limitHit = false;
    await persistClientSettingsUpdate((settings) => {
      const upserted = upsertSavedPrompt(settings.savedPrompts, {
        id,
        title: draft.title,
        slug: draft.slug,
        content: draft.content,
        pinned: draft.pinned,
        now,
      });
      if (!upserted.ok) {
        limitHit = true;
        return settings;
      }
      return { ...settings, savedPrompts: upserted.prompts };
    });
    if (limitHit) {
      toastManager.add({
        type: "warning",
        title: m(msg("Global prompt limit reached")),
        description: m(
          msg`You can store up to ${{ max: MAX_SAVED_PROMPTS_PER_SCOPE }} global saved prompts.`,
        ),
      });
      return false;
    }
    return true;
  };

  return (
    <SettingsSection id="saved-prompts" title={gt`Saved prompts`}>
      <SettingsRow
        devicePreference
        {...setting("saved-prompts-global")}
        description={gt`Permanent prompts saved on this device across every project and environment. Insert them from the Stash drawer or by typing :shortcut in the composer.`}
      >
        <DeviceEditorLock>
          <SavedPromptList
            prompts={globalPrompts}
            scope="global"
            emptyText={gt`No global saved prompts yet.`}
            onAdd={() => setDialog({ initialScope: "global" as SavedPromptScope })}
            onEdit={(prompt) => setDialog({ editing: { prompt, scope: "global" } })}
            onTogglePin={(prompt) =>
              void persistClientSettingsUpdate((settings) => ({
                ...settings,
                savedPrompts: toggleSavedPromptPinned(
                  settings.savedPrompts,
                  prompt.id,
                  new Date().toISOString(),
                ),
              }))
            }
            onDelete={(prompt) =>
              void persistClientSettingsUpdate((settings) => ({
                ...settings,
                savedPrompts: removeSavedPrompt(settings.savedPrompts, prompt.id),
              }))
            }
          />
        </DeviceEditorLock>
      </SettingsRow>
      <ProjectSavedPromptsRow />
      {dialog ? (
        <SavedPromptDialog
          initial={dialog}
          canSaveProject={false}
          lockedScope="global"
          onSave={handleSaveGlobal}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </SettingsSection>
  );
}
