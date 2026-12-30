import {
  deriveSavedPromptTitle,
  savedPromptPreview,
  searchSavedPrompts,
  stripTransientPromptContextForSave,
  validateSavedPromptDraft,
  type ResolvedSavedPromptScope,
  type ScopedSavedPrompt,
} from "@t3tools/client-runtime/saved-prompts";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { Sheet } from "../../components/ui/Sheet";
import type { MobileSavePromptInput } from "./useSavedPrompts";

type EditorState =
  | { readonly mode: "list" }
  | {
      readonly mode: "edit";
      readonly editing?: ScopedSavedPrompt | undefined;
      readonly title: string;
      readonly slug: string;
      readonly content: string;
      readonly scope: ResolvedSavedPromptScope;
      readonly pinned: boolean;
      readonly error: string | null;
    };

export function ComposerSavedPromptsSheet(props: {
  readonly prompts: ReadonlyArray<ScopedSavedPrompt>;
  readonly draftText: string;
  readonly canSaveProject: boolean;
  readonly canEditServerPrompts: boolean;
  readonly onInsert: (content: string) => void;
  readonly onSave: (draft: MobileSavePromptInput) => Promise<boolean>;
  readonly onDelete: (entry: ScopedSavedPrompt) => Promise<boolean>;
  readonly onTogglePin: (entry: ScopedSavedPrompt) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [state, setState] = useState<EditorState>({ mode: "list" });

  const filtered = searchSavedPrompts(props.prompts, query);
  const hasDraft = props.draftText.trim().length > 0;

  const openEditor = (options?: { editing?: ScopedSavedPrompt; fromDraft?: boolean }) => {
    const editing = options?.editing;
    if (editing) {
      setState({
        mode: "edit",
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
      ? stripTransientPromptContextForSave(props.draftText).content
      : "";
    setState({
      mode: "edit",
      title: content.length > 0 ? deriveSavedPromptTitle(content) : "",
      slug: "",
      content,
      scope: props.canSaveProject ? "project" : "global",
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
    const ok = await props.onSave({
      id: state.editing?.prompt.id,
      previousScope: state.editing?.scope,
      scope: state.scope,
      title: validation.value.title,
      slug: validation.value.slug,
      content: validation.value.content,
      pinned: validation.value.pinned,
    });
    setSaving(false);
    if (ok) {
      setState({ mode: "list" });
    }
  };

  return (
    <Sheet
      open
      title={
        state.mode === "edit"
          ? state.editing
            ? gt`Edit saved prompt`
            : gt`Save prompt`
          : gt`Saved prompts`
      }
      onClose={props.onClose}
    >
      {state.mode === "edit" ? (
        <ScrollView
          className="max-h-[75vh]"
          contentContainerClassName="gap-3.5 px-4 pb-6"
          keyboardShouldPersistTaps="handled"
        >
          <View className="flex-row flex-wrap gap-2">
            <Chip
              label={gt`Project`}
              selected={state.scope === "project"}
              disabled={!props.canSaveProject}
              onPress={() => {
                if (props.canSaveProject) setState({ ...state, scope: "project" });
              }}
            />
            {state.editing?.scope === "environment" ? (
              <Chip
                label={gt`Shared`}
                selected={state.scope === "environment"}
                disabled={!props.canEditServerPrompts}
                onPress={() => {
                  if (props.canEditServerPrompts) setState({ ...state, scope: "environment" });
                }}
              />
            ) : null}
            <Chip
              label={gt`Global`}
              selected={state.scope === "global"}
              onPress={() => setState({ ...state, scope: "global" })}
            />
            <Chip
              label={state.pinned ? gt`Pinned` : gt`Pin`}
              selected={state.pinned}
              onPress={() => setState({ ...state, pinned: !state.pinned })}
            />
          </View>

          <View className="gap-1.5">
            <Text className="font-t3-medium text-sm text-foreground-muted">{gt`Title`}</Text>
            <TextInput
              accessibilityLabel={gt`Title`}
              placeholder={gt`e.g. PR review checklist`}
              value={state.title}
              onChangeText={(title) => setState({ ...state, title, error: null })}
              editable={!saving}
            />
          </View>

          <View className="gap-1.5">
            <Text className="font-t3-medium text-sm text-foreground-muted">
              {gt`Shortcut (optional)`}
            </Text>
            <TextInput
              accessibilityLabel={gt`Shortcut`}
              placeholder={gt`e.g. review`}
              value={state.slug}
              onChangeText={(slug) => setState({ ...state, slug, error: null })}
              editable={!saving}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
            />
          </View>

          <View className="gap-1.5">
            <Text className="font-t3-medium text-sm text-foreground-muted">{gt`Prompt`}</Text>
            <TextInput
              accessibilityLabel={gt`Prompt`}
              placeholder={gt`Write reusable instructions…`}
              value={state.content}
              onChangeText={(content) => setState({ ...state, content, error: null })}
              editable={!saving}
              multiline
              textAlignVertical="top"
              className="min-h-[120px]"
            />
          </View>

          {state.error ? (
            <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
              {state.error}
            </Text>
          ) : null}

          <View className="flex-row gap-2">
            <View className="flex-1">
              <Button
                label={gt`Back`}
                tone="secondary"
                fullWidth
                disabled={saving}
                onPress={() => setState({ mode: "list" })}
              />
            </View>
            <View className="flex-1">
              <Button
                label={state.editing ? gt`Save changes` : gt`Save prompt`}
                tone="primary"
                fullWidth
                disabled={saving}
                onPress={() => void submitEditor()}
              />
            </View>
          </View>
        </ScrollView>
      ) : (
        <ScrollView
          className="max-h-[75vh]"
          contentContainerClassName="gap-3 px-4 pb-6"
          keyboardShouldPersistTaps="handled"
        >
          <View className="flex-row gap-2">
            {hasDraft ? (
              <View className="flex-1">
                <Button
                  label={gt`Save draft`}
                  tone="primary"
                  fullWidth
                  onPress={() => openEditor({ fromDraft: true })}
                />
              </View>
            ) : null}
            <View className="flex-1">
              <Button
                label={gt`New prompt`}
                tone={hasDraft ? "secondary" : "primary"}
                fullWidth
                onPress={() => openEditor()}
              />
            </View>
          </View>

          {props.prompts.length > 3 ? (
            <TextInput
              accessibilityLabel={gt`Filter saved prompts`}
              placeholder={gt`Filter saved prompts…`}
              value={query}
              onChangeText={setQuery}
              autoCapitalize="none"
              autoCorrect={false}
            />
          ) : null}

          {filtered.length === 0 ? (
            <Text className="py-4 text-center text-sm text-foreground-muted">
              {query.length > 0
                ? gt`No saved prompts match that filter.`
                : gt`No saved prompts yet. Save prompts globally or per project, then insert them here or with :shortcut.`}
            </Text>
          ) : (
            <View className="overflow-hidden rounded-xl border border-border">
              {filtered.map((entry, index) => {
                const canModify = entry.scope === "global" || props.canEditServerPrompts;
                const scopeLabel =
                  entry.scope === "project"
                    ? gt`Project`
                    : entry.scope === "environment"
                      ? gt`Shared`
                      : gt`Global`;
                return (
                  <View
                    key={`${entry.scope}:${entry.prompt.id}`}
                    className="flex-row items-center gap-2 border-border px-3.5 py-2.5"
                    style={{
                      borderBottomWidth:
                        index === filtered.length - 1 ? 0 : StyleSheet.hairlineWidth,
                    }}
                  >
                    <Pressable
                      accessibilityRole="button"
                      className="min-w-0 flex-1 gap-0.5 active:opacity-60"
                      onPress={() => {
                        props.onInsert(entry.prompt.content);
                        props.onClose();
                      }}
                    >
                      <View className="flex-row items-center gap-1.5">
                        {entry.prompt.pinned ? (
                          <SymbolView
                            name="pin"
                            size={12}
                            tintColorClassName="accent-tint"
                            type="monochrome"
                          />
                        ) : null}
                        <Text
                          className="shrink text-base font-t3-medium text-foreground"
                          numberOfLines={1}
                        >
                          {entry.prompt.title}
                        </Text>
                        {entry.prompt.slug ? (
                          <Text className="font-mono text-xs text-foreground-muted">
                            :{entry.prompt.slug}
                          </Text>
                        ) : null}
                        <Text className="text-xs text-foreground-tertiary">· {scopeLabel}</Text>
                      </View>
                      <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                        {savedPromptPreview(entry.prompt.content, 90)}
                      </Text>
                    </Pressable>
                    {canModify ? (
                      <View className="flex-row items-center gap-1">
                        <Pressable
                          accessibilityLabel={
                            entry.prompt.pinned ? gt`Unpin saved prompt` : gt`Pin saved prompt`
                          }
                          accessibilityRole="button"
                          className="p-1.5 active:opacity-60"
                          onPress={() => void props.onTogglePin(entry)}
                        >
                          <SymbolView
                            name={entry.prompt.pinned ? "pin.slash" : "pin"}
                            size={14}
                            tintColorClassName="accent-icon-subtle"
                            type="monochrome"
                          />
                        </Pressable>
                        <Pressable
                          accessibilityLabel={gt`Edit saved prompt`}
                          accessibilityRole="button"
                          className="p-1.5 active:opacity-60"
                          onPress={() => openEditor({ editing: entry })}
                        >
                          <SymbolView
                            name="pencil"
                            size={14}
                            tintColorClassName="accent-icon-subtle"
                            type="monochrome"
                          />
                        </Pressable>
                        <Pressable
                          accessibilityLabel={gt`Delete saved prompt`}
                          accessibilityRole="button"
                          className="p-1.5 active:opacity-60"
                          onPress={() => void props.onDelete(entry)}
                        >
                          <SymbolView
                            name="trash"
                            size={14}
                            tintColorClassName="accent-danger"
                            type="monochrome"
                          />
                        </Pressable>
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          )}
        </ScrollView>
      )}
    </Sheet>
  );
}
