import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  buildProjectSavedPromptsPatch,
  removeSavedPrompt,
  resolveVisibleSavedPrompts,
  toggleSavedPromptPinned,
  upsertSavedPrompt,
  type ResolvedSavedPromptScope,
  type ScopedSavedPrompt,
} from "@t3tools/client-runtime/saved-prompts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { MAX_SAVED_PROMPTS_PER_SCOPE, type SavedPrompt } from "@t3tools/contracts/savedPrompt";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import * as Atom from "effect/reactivity/Atom";
import { msg, useMessages } from "gt-react";

import { toastManager } from "~/components/ui/toast";
import { persistClientSettingsUpdate, useClientSettings } from "~/hooks/useSettings";
import { randomUUID } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

const NO_PROMPTS: ReadonlyArray<SavedPrompt> = [];
const emptyServerSettingsAtom = Atom.make<ServerSettings | null>(null);

const selectGlobalSavedPrompts = (settings: {
  readonly savedPrompts: ReadonlyArray<SavedPrompt>;
}) => settings.savedPrompts;

export interface SaveSavedPromptInput {
  readonly id?: string | undefined;
  readonly previousScope?: ResolvedSavedPromptScope | undefined;
  readonly scope: ResolvedSavedPromptScope;
  readonly title: string;
  readonly slug?: string | undefined;
  readonly content: string;
  readonly pinned?: boolean | undefined;
}

export function useSavedPrompts(input: {
  readonly environmentId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
}) {
  const { environmentId, projectId } = input;
  const m = useMessages();
  const globalPrompts = useClientSettings(selectGlobalSavedPrompts);
  const serverSettings = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : emptyServerSettingsAtom,
  );
  const canEditServerSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const persistServerSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "saved prompts update",
    reportFailure: false,
  });

  const projectPrompts =
    projectId !== null
      ? (serverSettings?.projectSettingsOverrides[projectId]?.projectSavedPrompts ?? NO_PROMPTS)
      : NO_PROMPTS;
  const environmentPrompts = serverSettings?.projectSavedPrompts ?? NO_PROMPTS;

  const visiblePrompts = resolveVisibleSavedPrompts({
    globalPrompts,
    projectPrompts,
    environmentPrompts,
    projectId,
  });

  const canSaveProjectPrompt =
    environmentId !== null &&
    projectId !== null &&
    serverSettings !== null &&
    canEditServerSettings;

  const writeProjectPrompts = async (
    targetEnvironmentId: EnvironmentId,
    targetProjectId: ProjectId,
    nextPrompts: ReadonlyArray<SavedPrompt>,
  ): Promise<boolean> => {
    const current =
      appAtomRegistry.get(serverEnvironment.settingsValueAtom(targetEnvironmentId)) ??
      DEFAULT_SERVER_SETTINGS;
    const patch = buildProjectSavedPromptsPatch(current, targetProjectId, nextPrompts);
    const result = await persistServerSettings({
      environmentId: targetEnvironmentId,
      input: { patch },
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: m(msg("Could not save project prompt")),
          description: errorDisplayMessage(squashAtomCommandFailure(result), m),
        });
      }
      return false;
    }
    return true;
  };

  const writeEnvironmentPrompts = async (
    targetEnvironmentId: EnvironmentId,
    nextPrompts: ReadonlyArray<SavedPrompt>,
  ): Promise<boolean> => {
    const result = await persistServerSettings({
      environmentId: targetEnvironmentId,
      input: { patch: { projectSavedPrompts: nextPrompts } },
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: m(msg("Could not update shared prompts")),
          description: errorDisplayMessage(squashAtomCommandFailure(result), m),
        });
      }
      return false;
    }
    return true;
  };

  const savePrompt = async (draft: SaveSavedPromptInput): Promise<boolean> => {
    const now = new Date().toISOString();
    const id = draft.id ?? randomUUID();

    if (draft.scope === "environment") {
      if (!environmentId || !canEditServerSettings) {
        toastManager.add({
          type: "error",
          title: m(msg("Cannot save a shared prompt here")),
          description: m(msg("This connection lacks permission to change environment settings.")),
        });
        return false;
      }
      const current =
        appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))
          ?.projectSavedPrompts ?? NO_PROMPTS;
      const upserted = upsertSavedPrompt(current, {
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
          title: m(msg("Shared prompt limit reached")),
          description: m(
            msg`Each environment can store up to ${{ max: MAX_SAVED_PROMPTS_PER_SCOPE }} shared prompts.`,
          ),
        });
        return false;
      }
      const ok = await writeEnvironmentPrompts(environmentId, upserted.prompts);
      if (!ok) return false;
      if (draft.previousScope === "global" && draft.id) {
        await persistClientSettingsUpdate((settings) => ({
          ...settings,
          savedPrompts: removeSavedPrompt(settings.savedPrompts, draft.id!),
        }));
      } else if (draft.previousScope === "project" && draft.id && projectId) {
        const projCurrent =
          appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))
            ?.projectSettingsOverrides[projectId]?.projectSavedPrompts ?? NO_PROMPTS;
        await writeProjectPrompts(
          environmentId,
          projectId,
          removeSavedPrompt(projCurrent, draft.id),
        );
      }
      return true;
    }

    if (draft.scope === "project") {
      if (!environmentId || !projectId || !canEditServerSettings) {
        toastManager.add({
          type: "error",
          title: m(msg("Cannot save a project prompt here")),
          description: m(msg("Select a project with settings permission, or save globally.")),
        });
        return false;
      }
      const current =
        appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))
          ?.projectSettingsOverrides[projectId]?.projectSavedPrompts ?? NO_PROMPTS;
      const upserted = upsertSavedPrompt(current, {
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
          title: m(msg("Project prompt limit reached")),
          description: m(
            msg`Each project can store up to ${{ max: MAX_SAVED_PROMPTS_PER_SCOPE }} saved prompts.`,
          ),
        });
        return false;
      }
      const ok = await writeProjectPrompts(environmentId, projectId, upserted.prompts);
      if (!ok) return false;
      if (draft.previousScope === "global" && draft.id) {
        await persistClientSettingsUpdate((settings) => ({
          ...settings,
          savedPrompts: removeSavedPrompt(settings.savedPrompts, draft.id!),
        }));
      } else if (draft.previousScope === "environment" && draft.id) {
        const envCurrent =
          appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))
            ?.projectSavedPrompts ?? NO_PROMPTS;
        await writeEnvironmentPrompts(environmentId, removeSavedPrompt(envCurrent, draft.id));
      }
      return true;
    }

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
    if (draft.previousScope === "project" && draft.id && environmentId && projectId) {
      const current =
        appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))
          ?.projectSettingsOverrides[projectId]?.projectSavedPrompts ?? NO_PROMPTS;
      await writeProjectPrompts(environmentId, projectId, removeSavedPrompt(current, draft.id));
    } else if (draft.previousScope === "environment" && draft.id && environmentId) {
      const envCurrent =
        appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))
          ?.projectSavedPrompts ?? NO_PROMPTS;
      await writeEnvironmentPrompts(environmentId, removeSavedPrompt(envCurrent, draft.id));
    }
    return true;
  };

  const deletePrompt = async (entry: ScopedSavedPrompt): Promise<boolean> => {
    if (entry.scope === "global") {
      await persistClientSettingsUpdate((settings) => ({
        ...settings,
        savedPrompts: removeSavedPrompt(settings.savedPrompts, entry.prompt.id),
      }));
      return true;
    }
    if (!environmentId || !canEditServerSettings) return false;
    if (entry.scope === "environment") {
      const current =
        appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))
          ?.projectSavedPrompts ?? NO_PROMPTS;
      return writeEnvironmentPrompts(environmentId, removeSavedPrompt(current, entry.prompt.id));
    }
    const targetProjectId = entry.projectId ?? projectId;
    if (!targetProjectId) return false;
    const current =
      appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))
        ?.projectSettingsOverrides[targetProjectId]?.projectSavedPrompts ?? NO_PROMPTS;
    return writeProjectPrompts(
      environmentId,
      targetProjectId,
      removeSavedPrompt(current, entry.prompt.id),
    );
  };

  const togglePin = async (entry: ScopedSavedPrompt): Promise<boolean> => {
    const now = new Date().toISOString();
    if (entry.scope === "global") {
      await persistClientSettingsUpdate((settings) => ({
        ...settings,
        savedPrompts: toggleSavedPromptPinned(settings.savedPrompts, entry.prompt.id, now),
      }));
      return true;
    }
    if (!environmentId || !canEditServerSettings) return false;
    if (entry.scope === "environment") {
      const current =
        appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))
          ?.projectSavedPrompts ?? NO_PROMPTS;
      return writeEnvironmentPrompts(
        environmentId,
        toggleSavedPromptPinned(current, entry.prompt.id, now),
      );
    }
    const targetProjectId = entry.projectId ?? projectId;
    if (!targetProjectId) return false;
    const current =
      appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))
        ?.projectSettingsOverrides[targetProjectId]?.projectSavedPrompts ?? NO_PROMPTS;
    return writeProjectPrompts(
      environmentId,
      targetProjectId,
      toggleSavedPromptPinned(current, entry.prompt.id, now),
    );
  };

  return {
    globalPrompts,
    projectPrompts,
    environmentPrompts,
    visiblePrompts,
    canSaveProjectPrompt,
    canEditServerSettings,
    savePrompt,
    deletePrompt,
    togglePin,
  };
}
