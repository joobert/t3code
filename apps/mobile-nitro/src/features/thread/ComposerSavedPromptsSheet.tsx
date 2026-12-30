import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  buildProjectSavedPromptsPatch,
  deriveSavedPromptTitle,
  removeSavedPrompt,
  resolveVisibleSavedPrompts,
  savedPromptPreview,
  searchSavedPrompts,
  stripTransientPromptContextForSave,
  toggleSavedPromptPinned,
  upsertSavedPrompt,
  validateSavedPromptDraft,
  type ResolvedSavedPromptScope,
  type ScopedSavedPrompt,
} from "@t3tools/client-runtime/saved-prompts";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { MAX_SAVED_PROMPTS_PER_SCOPE, type SavedPrompt } from "@t3tools/contracts/savedPrompt";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { T3UIKit } from "app-t3uikit";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useState } from "react";
import { renderRoot, Text, TextInput, View, ViewController } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import { preferencesAtom, readPreferences, savePreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { showAlert } from "../../ui/uikit.ts";
import { Chip } from "./AgentRequestCards.tsx";

const NO_PROMPTS: ReadonlyArray<SavedPrompt> = [];

interface SheetTarget {
  readonly session: number;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly draftText: string;
  readonly onInsert: (content: string) => void;
}

type EditorState =
  | { readonly mode: "list" }
  | {
      readonly mode: "edit";
      readonly editorKey: number;
      readonly editing?: ScopedSavedPrompt | undefined;
      readonly title: string;
      readonly slug: string;
      readonly content: string;
      readonly scope: ResolvedSavedPromptScope;
      readonly pinned: boolean;
      readonly error: string | null;
    };

const sheetTargetAtom = Atom.make<SheetTarget | null>(null).pipe(Atom.keepAlive);
let sheet: ViewController | undefined;
let native: T3UIKit | undefined;
let sessions = 0;
let editorCounter = 0;
const uikit = () => (native ??= new T3UIKit());

export function openComposerSavedPromptsSheet(input: Omit<SheetTarget, "session">): void {
  const target = { ...input, session: ++sessions };
  appAtomRegistry.set(sheetTargetAtom, target);
  if (sheet === undefined) {
    sheet = new ViewController();
    renderRoot(
      <RegistryContext.Provider value={appAtomRegistry}>
        <SheetHost />
      </RegistryContext.Provider>,
      sheet,
    );
  }
  uikit().presentSheet(
    sheet,
    mNow(msg("Saved prompts")),
    "",
    () => {},
    () => {
      if (appAtomRegistry.get(sheetTargetAtom)?.session === target.session) {
        appAtomRegistry.set(sheetTargetAtom, null);
      }
    },
  );
}

function SheetHost() {
  const target = useAtomValue(sheetTargetAtom);
  return target === null ? null : <SheetContent key={target.session} target={target} />;
}

function SheetContent(props: { readonly target: SheetTarget }) {
  const { target } = props;
  const theme = useTheme();
  const m = useMessages();
  const preferences = useAtomValue(preferencesAtom);
  const serverSettings = useAtomValue(serverEnvironment.settingsValueAtom(target.environmentId));
  const canEditServerSettings = useEnvironmentScope(target.environmentId, AuthSettingsWriteScope);

  const globalPrompts = preferences.savedPrompts;
  const projectPrompts =
    target.projectId !== null
      ? (serverSettings?.projectSettingsOverrides[target.projectId]?.projectSavedPrompts ??
        NO_PROMPTS)
      : NO_PROMPTS;
  const environmentPrompts = serverSettings?.projectSavedPrompts ?? NO_PROMPTS;
  const visiblePrompts = resolveVisibleSavedPrompts({
    globalPrompts,
    projectPrompts,
    environmentPrompts,
    projectId: target.projectId,
  });

  const canSaveProject =
    target.projectId !== null && serverSettings !== null && canEditServerSettings;
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [state, setState] = useState<EditorState>({ mode: "list" });

  const filtered = searchSavedPrompts(visiblePrompts, query);
  const hasDraft = target.draftText.trim().length > 0;

  const persistProject = async (
    targetProjectId: ProjectId,
    nextPrompts: ReadonlyArray<SavedPrompt>,
  ): Promise<boolean> => {
    const current =
      appAtomRegistry.get(serverEnvironment.settingsValueAtom(target.environmentId)) ??
      DEFAULT_SERVER_SETTINGS;
    const patch = buildProjectSavedPromptsPatch(current, targetProjectId, nextPrompts);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      { environmentId: target.environmentId, input: { patch } },
      { reportFailure: false },
    );
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        void showAlert(
          m(msg("Could not save project prompt")),
          errorDisplayMessage(squashAtomCommandFailure(result), m) ?? m(msg("Try again.")),
        );
      }
      return false;
    }
    return true;
  };

  const persistEnvironment = async (nextPrompts: ReadonlyArray<SavedPrompt>): Promise<boolean> => {
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      {
        environmentId: target.environmentId,
        input: { patch: { projectSavedPrompts: nextPrompts } },
      },
      { reportFailure: false },
    );
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        void showAlert(
          m(msg("Could not update shared prompts")),
          errorDisplayMessage(squashAtomCommandFailure(result), m) ?? m(msg("Try again.")),
        );
      }
      return false;
    }
    return true;
  };

  const openEditor = (options?: { editing?: ScopedSavedPrompt; fromDraft?: boolean }) => {
    const editing = options?.editing;
    const editorKey = ++editorCounter;
    if (editing) {
      setState({
        mode: "edit",
        editorKey,
        editing,
        title: editing.prompt.title,
        slug: editing.prompt.slug ?? "",
        content: editing.prompt.content,
        scope: editing.scope,
        pinned: editing.prompt.pinned === true,
        error: null,
      });
      return;
    }
    const content = options?.fromDraft
      ? stripTransientPromptContextForSave(target.draftText).content
      : "";
    setState({
      mode: "edit",
      editorKey,
      title: content.length > 0 ? deriveSavedPromptTitle(content) : "",
      slug: "",
      content,
      scope: canSaveProject ? "project" : "global",
      pinned: false,
      error: null,
    });
  };

  const submitEditor = async () => {
    if (state.mode !== "edit" || saving) return;
    const validation = validateSavedPromptDraft(
      {
        title: state.title,
        slug: state.slug.trim().length > 0 ? state.slug : undefined,
        content: state.content,
        pinned: state.pinned,
      },
      m,
    );
    if (!validation.ok) {
      setState({ ...state, error: validation.message });
      return;
    }
    setSaving(true);
    const now = new Date().toISOString();
    const id = state.editing?.prompt.id ?? randomUUID();
    const previousScope = state.editing?.scope;

    let ok = false;
    if (state.scope === "environment") {
      if (canEditServerSettings) {
        const current =
          appAtomRegistry.get(serverEnvironment.settingsValueAtom(target.environmentId))
            ?.projectSavedPrompts ?? NO_PROMPTS;
        const upserted = upsertSavedPrompt(current, {
          id,
          title: validation.value.title,
          slug: validation.value.slug,
          content: validation.value.content,
          pinned: validation.value.pinned,
          now,
        });
        if (!upserted.ok) {
          void showAlert(
            m(msg("Shared prompt limit reached")),
            m(
              msg`Each environment can store up to ${{ max: MAX_SAVED_PROMPTS_PER_SCOPE }} shared prompts.`,
            ),
          );
        } else {
          ok = await persistEnvironment(upserted.prompts);
          if (ok && previousScope === "global" && state.editing) {
            await savePreferences({
              savedPrompts: removeSavedPrompt(
                readPreferences().savedPrompts,
                state.editing.prompt.id,
              ),
            });
          } else if (ok && previousScope === "project" && state.editing && target.projectId) {
            const projCurrent =
              appAtomRegistry.get(serverEnvironment.settingsValueAtom(target.environmentId))
                ?.projectSettingsOverrides[target.projectId]?.projectSavedPrompts ?? NO_PROMPTS;
            await persistProject(
              target.projectId,
              removeSavedPrompt(projCurrent, state.editing.prompt.id),
            );
          }
        }
      }
    } else if (state.scope === "project") {
      if (target.projectId && canEditServerSettings) {
        const current =
          appAtomRegistry.get(serverEnvironment.settingsValueAtom(target.environmentId))
            ?.projectSettingsOverrides[target.projectId]?.projectSavedPrompts ?? NO_PROMPTS;
        const upserted = upsertSavedPrompt(current, {
          id,
          title: validation.value.title,
          slug: validation.value.slug,
          content: validation.value.content,
          pinned: validation.value.pinned,
          now,
        });
        if (!upserted.ok) {
          void showAlert(
            m(msg("Project prompt limit reached")),
            m(
              msg`Each project can store up to ${{ max: MAX_SAVED_PROMPTS_PER_SCOPE }} saved prompts.`,
            ),
          );
        } else {
          ok = await persistProject(target.projectId, upserted.prompts);
          if (ok && previousScope === "global" && state.editing) {
            await savePreferences({
              savedPrompts: removeSavedPrompt(
                readPreferences().savedPrompts,
                state.editing.prompt.id,
              ),
            });
          } else if (ok && previousScope === "environment" && state.editing) {
            const envCurrent =
              appAtomRegistry.get(serverEnvironment.settingsValueAtom(target.environmentId))
                ?.projectSavedPrompts ?? NO_PROMPTS;
            await persistEnvironment(removeSavedPrompt(envCurrent, state.editing.prompt.id));
          }
        }
      }
    } else {
      const upserted = upsertSavedPrompt(readPreferences().savedPrompts, {
        id,
        title: validation.value.title,
        slug: validation.value.slug,
        content: validation.value.content,
        pinned: validation.value.pinned,
        now,
      });
      if (!upserted.ok) {
        void showAlert(
          m(msg("Global prompt limit reached")),
          m(msg`You can store up to ${{ max: MAX_SAVED_PROMPTS_PER_SCOPE }} global saved prompts.`),
        );
      } else {
        await savePreferences({ savedPrompts: upserted.prompts });
        ok = true;
        if (previousScope === "project" && state.editing && target.projectId) {
          const current =
            appAtomRegistry.get(serverEnvironment.settingsValueAtom(target.environmentId))
              ?.projectSettingsOverrides[target.projectId]?.projectSavedPrompts ?? NO_PROMPTS;
          await persistProject(
            target.projectId,
            removeSavedPrompt(current, state.editing.prompt.id),
          );
        } else if (previousScope === "environment" && state.editing) {
          const envCurrent =
            appAtomRegistry.get(serverEnvironment.settingsValueAtom(target.environmentId))
              ?.projectSavedPrompts ?? NO_PROMPTS;
          await persistEnvironment(removeSavedPrompt(envCurrent, state.editing.prompt.id));
        }
      }
    }
    setSaving(false);
    if (ok) {
      setState({ mode: "list" });
    }
  };

  const handleTogglePin = async (entry: ScopedSavedPrompt) => {
    const now = new Date().toISOString();
    if (entry.scope === "global") {
      await savePreferences({
        savedPrompts: toggleSavedPromptPinned(readPreferences().savedPrompts, entry.prompt.id, now),
      });
      return;
    }
    if (!canEditServerSettings) return;
    if (entry.scope === "environment") {
      const current =
        appAtomRegistry.get(serverEnvironment.settingsValueAtom(target.environmentId))
          ?.projectSavedPrompts ?? NO_PROMPTS;
      await persistEnvironment(toggleSavedPromptPinned(current, entry.prompt.id, now));
      return;
    }
    const targetProjectId = entry.projectId ?? target.projectId;
    if (!targetProjectId) return;
    const current =
      appAtomRegistry.get(serverEnvironment.settingsValueAtom(target.environmentId))
        ?.projectSettingsOverrides[targetProjectId]?.projectSavedPrompts ?? NO_PROMPTS;
    await persistProject(targetProjectId, toggleSavedPromptPinned(current, entry.prompt.id, now));
  };

  const handleDelete = async (entry: ScopedSavedPrompt) => {
    if (entry.scope === "global") {
      await savePreferences({
        savedPrompts: removeSavedPrompt(readPreferences().savedPrompts, entry.prompt.id),
      });
      return;
    }
    if (!canEditServerSettings) return;
    if (entry.scope === "environment") {
      const current =
        appAtomRegistry.get(serverEnvironment.settingsValueAtom(target.environmentId))
          ?.projectSavedPrompts ?? NO_PROMPTS;
      await persistEnvironment(removeSavedPrompt(current, entry.prompt.id));
      return;
    }
    const targetProjectId = entry.projectId ?? target.projectId;
    if (!targetProjectId) return;
    const current =
      appAtomRegistry.get(serverEnvironment.settingsValueAtom(target.environmentId))
        ?.projectSettingsOverrides[targetProjectId]?.projectSavedPrompts ?? NO_PROMPTS;
    await persistProject(targetProjectId, removeSavedPrompt(current, entry.prompt.id));
  };

  if (state.mode === "edit") {
    return (
      <ScrollPage
        gap={16}
        paddingTop={16}
        paddingBottom={24}
        paddingHorizontal={20}
        background={theme.sheet}
      >
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Chip
            label={m(msg("Project"))}
            selected={state.scope === "project"}
            disabled={!canSaveProject || saving}
            onPress={() => {
              if (canSaveProject) setState({ ...state, scope: "project" });
            }}
          />
          {state.editing?.scope === "environment" ? (
            <Chip
              label={m(msg("Shared"))}
              selected={state.scope === "environment"}
              disabled={!canEditServerSettings || saving}
              onPress={() => {
                if (canEditServerSettings) setState({ ...state, scope: "environment" });
              }}
            />
          ) : null}
          <Chip
            label={m(msg("Global"))}
            selected={state.scope === "global"}
            disabled={saving}
            onPress={() => setState({ ...state, scope: "global" })}
          />
          <Chip
            label={state.pinned ? m(msg("Pinned")) : m(msg("Pin"))}
            selected={state.pinned}
            disabled={saving}
            onPress={() => setState({ ...state, pinned: !state.pinned })}
          />
        </View>
        <GroupedSection title={m(msg("Title"))}>
          <View layout={{ padding: 12 }}>
            <TextInput
              key={`title-${state.editorKey}`}
              defaultValue={state.title}
              placeholder={m(msg("e.g. PR review checklist"))}
              onTextChanged={(change) => setState({ ...state, title: change.text, error: null })}
            />
          </View>
        </GroupedSection>
        <GroupedSection title={m(msg("Shortcut (optional)"))}>
          <View layout={{ padding: 12 }}>
            <TextInput
              key={`slug-${state.editorKey}`}
              defaultValue={state.slug}
              placeholder={m(msg("e.g. review"))}
              onTextChanged={(change) => setState({ ...state, slug: change.text, error: null })}
            />
          </View>
        </GroupedSection>
        <GroupedSection title={m(msg("Prompt"))}>
          <View layout={{ padding: 12 }}>
            <TextInput
              key={`content-${state.editorKey}`}
              defaultValue={state.content}
              placeholder={m(msg("Write reusable instructions…"))}
              multiline
              layout={{ minHeight: 120 }}
              onTextChanged={(change) => setState({ ...state, content: change.text, error: null })}
            />
          </View>
        </GroupedSection>
        {state.error ? (
          <Text fontSize={13} lineHeight={18} color={theme.danger}>
            {state.error}
          </Text>
        ) : null}
        <View layout={{ flexDirection: "row", gap: 8 }}>
          <View layout={{ flex: 1 }}>
            <Button
              label={m(msg("Back"))}
              tone="secondary"
              fullWidth
              disabled={saving}
              onPress={() => setState({ mode: "list" })}
            />
          </View>
          <View layout={{ flex: 1 }}>
            <Button
              label={state.editing ? m(msg("Save changes")) : m(msg("Save prompt"))}
              tone="primary"
              fullWidth
              disabled={saving}
              onPress={() => void submitEditor()}
            />
          </View>
        </View>
      </ScrollPage>
    );
  }

  return (
    <ScrollPage
      gap={12}
      paddingTop={16}
      paddingBottom={24}
      paddingHorizontal={20}
      background={theme.sheet}
    >
      <View layout={{ flexDirection: "row", gap: 8 }}>
        {hasDraft ? (
          <View layout={{ flex: 1 }}>
            <Button
              label={m(msg("Save draft"))}
              tone="primary"
              fullWidth
              onPress={() => openEditor({ fromDraft: true })}
            />
          </View>
        ) : null}
        <View layout={{ flex: 1 }}>
          <Button
            label={m(msg("New prompt"))}
            tone={hasDraft ? "secondary" : "primary"}
            fullWidth
            onPress={() => openEditor()}
          />
        </View>
      </View>

      {visiblePrompts.length > 3 ? (
        <GroupedSection>
          <View layout={{ padding: 12 }}>
            <TextInput
              defaultValue={query}
              placeholder={m(msg("Filter saved prompts…"))}
              onTextChanged={(change) => setQuery(change.text)}
            />
          </View>
        </GroupedSection>
      ) : null}

      {filtered.length === 0 ? (
        <Text fontSize={14} lineHeight={20} color={theme.muted}>
          {query.length > 0
            ? m(msg("No saved prompts match that filter."))
            : m(
                msg(
                  "No saved prompts yet. Save prompts globally or per project, then insert them here or with :shortcut.",
                ),
              )}
        </Text>
      ) : (
        <View layout={{ gap: 8 }}>
          {filtered.map((entry) => {
            const canModify = entry.scope === "global" || canEditServerSettings;
            const scopeLabel =
              entry.scope === "project"
                ? m(msg("Project"))
                : entry.scope === "environment"
                  ? m(msg("Shared"))
                  : m(msg("Global"));
            return (
              <View
                key={`${entry.scope}:${entry.prompt.id}`}
                style={{ background: theme.card, cornerRadius: 12 }}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  paddingLeft: 12,
                  paddingRight: 8,
                  paddingTop: 10,
                  paddingBottom: 10,
                }}
              >
                <Pressable
                  onPress={() => {
                    target.onInsert(entry.prompt.content);
                    appAtomRegistry.set(sheetTargetAtom, null);
                    uikit().dismissSheet();
                  }}
                  layout={{ flex: 1, gap: 2 }}
                >
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    {entry.prompt.pinned ? (
                      <Icon name="pin.fill" size={12} color={theme.primary} />
                    ) : null}
                    <Text
                      fontSize={15}
                      fontWeight="medium"
                      color={theme.foreground}
                      numberOfLines={1}
                    >
                      {entry.prompt.title}
                    </Text>
                    {entry.prompt.slug ? (
                      <Text fontSize={12} color={theme.muted}>
                        :{entry.prompt.slug}
                      </Text>
                    ) : null}
                    <Text fontSize={12} color={theme.tertiary}>
                      · {scopeLabel}
                    </Text>
                  </View>
                  <Text fontSize={13} color={theme.muted} numberOfLines={1}>
                    {savedPromptPreview(entry.prompt.content, 90)}
                  </Text>
                </Pressable>
                {canModify ? (
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                    <Pressable
                      accessibilityTitle={
                        entry.prompt.pinned
                          ? m(msg("Unpin saved prompt"))
                          : m(msg("Pin saved prompt"))
                      }
                      onPress={() => void handleTogglePin(entry)}
                      layout={{ padding: 6 }}
                    >
                      <Icon
                        name={entry.prompt.pinned ? "pin.slash" : "pin"}
                        size={14}
                        color={theme.iconSubtle}
                      />
                    </Pressable>
                    <Pressable
                      accessibilityTitle={m(msg("Edit saved prompt"))}
                      onPress={() => openEditor({ editing: entry })}
                      layout={{ padding: 6 }}
                    >
                      <Icon name="pencil" size={14} color={theme.iconSubtle} />
                    </Pressable>
                    <Pressable
                      accessibilityTitle={m(msg("Delete saved prompt"))}
                      onPress={() => void handleDelete(entry)}
                      layout={{ padding: 6 }}
                    >
                      <Icon name="trash" size={14} color={theme.danger} />
                    </Pressable>
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      )}
    </ScrollPage>
  );
}
