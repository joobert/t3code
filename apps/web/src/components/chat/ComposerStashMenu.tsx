import { useAtomValue } from "@effect/atom-react";
import { composerModelMentionsToPlainText } from "@t3tools/client-runtime/composer-model-mentions";
import {
  savedPromptPreview,
  searchSavedPrompts,
  type ScopedSavedPrompt,
} from "@t3tools/client-runtime/saved-prompts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { graphemePrefix } from "@t3tools/shared/graphemes";
import { normalizeSearchText } from "@t3tools/shared/searchRanking";
import { mSource, msg, T, useGT, useMessages, Var, plural, part } from "gt-react";
import {
  BookmarkIcon,
  BookmarkPlusIcon,
  CopyPlusIcon,
  FileIcon,
  FileTextIcon,
  FolderIcon,
  GlobeIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  SearchIcon,
  ServerIcon,
} from "lucide-react";
import { memo, useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { assistantCitationsToPlainText } from "@t3tools/shared/assistantCitations";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { composerFileLinksToPlainText } from "@t3tools/shared/composerInlineTokens";

import { RelativeTime } from "../RelativeTime";
import type { MessageResolver } from "~/i18n/messages";
import { isElementOfAnyWindow, useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import { markdownProseDirection, type TextDirection } from "~/textDirection";
import { type PromptStashEntry } from "../../promptStashStore";
import { Button } from "../ui/button";
import { ComposerBanner } from "./ComposerBanner";
import { modelMentionKey, modelMentionKeysAtom } from "./ModelMentionChip";

const SNIPPET_MAX_CHARS = 90;
const COMPOSER_TEXTBOX_SELECTOR = 'textarea, [role="textbox"]';
const NO_MODEL_KEYS: ReadonlySet<string> = new Set();
const NO_SAVED_PROMPTS: ReadonlyArray<ScopedSavedPrompt> = [];

export type StashDrawerTab = "stashed" | "saved";

// The drawer portals out of its composer, so DOM ancestry cannot name the form it serves.
const drawerForms = new WeakMap<Element, RefObject<HTMLFormElement | null>>();

/** Whether an open stash drawer closes on Escape pressed at this target. */
export function stashDrawerTakesEscape(drawer: Element, target: Element) {
  return (
    target === target.ownerDocument.body ||
    !!target.closest('[data-prompt-stash-badge="true"]') ||
    drawer.contains(target) ||
    !!drawerForms.get(drawer)?.current?.contains(target)
  );
}

// A stash action can close the menu before the held key stops repeating.
function suppressHeldKey(key: "Backspace" | "Enter", composerForm: HTMLFormElement | null) {
  const view = composerForm?.ownerDocument.defaultView;
  if (!view || !composerForm) return;
  const heldKey = new AbortController();
  const capture = { capture: true, signal: heldKey.signal };
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== key) return;
    // A fresh press also clears the listener if the browser missed the keyup.
    if (event.type === "keyup" || !event.repeat) {
      heldKey.abort();
      return;
    }
    if (!isElementOfAnyWindow(event.target) || !composerForm.contains(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  view.addEventListener("keydown", onKey, capture);
  view.addEventListener("keyup", onKey, capture);
  view.addEventListener("blur", () => heldKey.abort(), { signal: heldKey.signal });
}

function missingImageCount(entry: PromptStashEntry): number {
  return entry.droppedImageNames.length + (entry.unreadableImageNames?.length ?? 0);
}

/**
 * The row shows a prompt on one line, but its direction is read before the line breaks go:
 * a tilde fence is only a fence at the start of a line.
 */
export function stashEntrySnippet(
  entry: PromptStashEntry,
  resolve: MessageResolver = mSource,
  modelKeys: ReadonlySet<string> = NO_MODEL_KEYS,
): { readonly text: string; readonly direction: TextDirection | undefined } {
  // Only a model the composer draws as a chip reads as its slug, as in the thread's title.
  const lines = assistantCitationsToPlainText(
    composerModelMentionsToPlainText(
      composerFileLinksToPlainText(
        replaceComposerContextReferences(entry.prompt, (reference) => reference.label),
      ),
      (_source, { instanceId, model }) =>
        modelKeys.has(modelMentionKey(instanceId, model)) ? model : undefined,
    ),
  )
    .trim()
    .replace(/\s+/g, (space) => (/[\r\n]/.test(space) ? "\n" : " "));
  if (lines.length > 0) {
    const trimmed = lines.replaceAll("\n", " ");
    if (trimmed.length <= SNIPPET_MAX_CHARS) {
      return { text: trimmed, direction: markdownProseDirection(lines, { flatten: true }) };
    }
    const end = graphemePrefix(trimmed, SNIPPET_MAX_CHARS).length;
    return {
      text: `${trimmed.slice(0, end).trimEnd()}…`,
      direction: markdownProseDirection(lines.slice(0, end), { flatten: true }),
    };
  }
  const text = stashAttachmentSummary(entry, resolve);
  return { text, direction: markdownProseDirection(text) };
}

function stashAttachmentSummary(entry: PromptStashEntry, resolve: MessageResolver): string {
  const imageCount =
    entry.attachments.length + missingImageCount(entry) + (entry.pendingImageCount ?? 0);
  const fileCount = entry.files?.length ?? 0;
  const attachmentCount = imageCount + fileCount;
  if (attachmentCount === 0) {
    return resolve(msg("(empty)"));
  }
  if (imageCount > 0 && fileCount > 0) {
    return resolve(
      msg`${plural(
        { count: attachmentCount },
        {
          one: part`(${{ count: attachmentCount }} attachment)`,
          other: part`(${{ count: attachmentCount }} attachments)`,
        },
      )}`,
    );
  }
  return fileCount > 0
    ? resolve(
        msg`${plural(
          { count: attachmentCount },
          {
            one: part`(${{ count: attachmentCount }} file)`,
            other: part`(${{ count: attachmentCount }} files)`,
          },
        )}`,
      )
    : resolve(
        msg`${plural(
          { count: attachmentCount },
          {
            one: part`(${{ count: attachmentCount }} image)`,
            other: part`(${{ count: attachmentCount }} images)`,
          },
        )}`,
      );
}

function savedPromptKey(entry: ScopedSavedPrompt): string {
  return `${entry.scope}:${entry.prompt.id}`;
}

/** Window capture gives the open menu priority over composer key handlers. */
export const ComposerStashMenu = memo(function ComposerStashMenu(props: {
  environmentId?: EnvironmentId | null;
  entries: ReadonlyArray<PromptStashEntry>;
  stashShortcutLabel: string | null;
  composerFormRef: RefObject<HTMLFormElement | null>;
  onRestore: (entry: PromptStashEntry) => void;
  onDelete: (entry: PromptStashEntry) => void;
  onClose: () => void;
  /** Optional permanent saved prompts support. Omitted keeps the classic single-tab stash drawer. */
  initialTab?: StashDrawerTab | undefined;
  savedPrompts?: ReadonlyArray<ScopedSavedPrompt>;
  hasComposerDraft?: boolean;
  canEditServerPrompts?: boolean;
  onInsertStashCopy?: (entry: PromptStashEntry) => void;
  onPromoteStashEntry?: (entry: PromptStashEntry) => void;
  onInsertSavedPrompt?: (entry: ScopedSavedPrompt) => void;
  onCreateSavedPrompt?: (fromDraft?: boolean) => void;
  onEditSavedPrompt?: (entry: ScopedSavedPrompt) => void;
  onDeleteSavedPrompt?: (entry: ScopedSavedPrompt) => void;
  onTogglePinSavedPrompt?: (entry: ScopedSavedPrompt) => void;
}) {
  const {
    entries,
    stashShortcutLabel,
    composerFormRef,
    onRestore,
    onDelete,
    onClose,
    onInsertStashCopy,
    onPromoteStashEntry,
    onInsertSavedPrompt,
    onCreateSavedPrompt,
    onEditSavedPrompt,
    onDeleteSavedPrompt,
    onTogglePinSavedPrompt,
  } = props;
  const savedPrompts = props.savedPrompts ?? NO_SAVED_PROMPTS;
  const hasSavedPromptsSupport =
    props.savedPrompts !== undefined || onInsertSavedPrompt !== undefined;
  const defaultTab: StashDrawerTab = !hasSavedPromptsSupport
    ? "stashed"
    : (props.initialTab ?? (entries.length === 0 && savedPrompts.length > 0 ? "saved" : "stashed"));

  const modelKeys = useAtomValue(modelMentionKeysAtom(props.environmentId ?? ""));
  const view = useOwnerWindow();
  const gt = useGT();
  const m = useMessages();
  const [activeTab, setActiveTab] = useState<StashDrawerTab>(defaultTab);
  const [searchQuery, setSearchQuery] = useState("");
  const [highlightedId, setHighlightedId] = useState<string | null>(
    defaultTab === "saved"
      ? savedPrompts[0]
        ? savedPromptKey(savedPrompts[0])
        : null
      : (entries[0]?.id ?? null),
  );

  const normalizedFilter = normalizeSearchText(searchQuery);
  const filteredStashEntries =
    normalizedFilter.length === 0
      ? entries
      : entries.filter((entry) => {
          const snippet = stashEntrySnippet(entry, m, modelKeys).text;
          return (
            normalizeSearchText(snippet).includes(normalizedFilter) ||
            normalizeSearchText(entry.prompt).includes(normalizedFilter)
          );
        });
  const filteredSavedPrompts = searchSavedPrompts(savedPrompts, searchQuery);

  const showSearchInput =
    hasSavedPromptsSupport &&
    (searchQuery.length > 0 ||
      (activeTab === "saved" ? savedPrompts.length > 3 : entries.length > 4));

  const highlightedStashEntry =
    activeTab === "stashed"
      ? (filteredStashEntries.find((entry) => entry.id === highlightedId) ??
        filteredStashEntries[0])
      : undefined;
  const highlightedSavedEntry =
    activeTab === "saved"
      ? (filteredSavedPrompts.find((entry) => savedPromptKey(entry) === highlightedId) ??
        filteredSavedPrompts[0])
      : undefined;

  const drawerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const focusBeforeOpenRef = useRef<HTMLElement | null>(null);

  const switchTab = (next: StashDrawerTab) => {
    setActiveTab(next);
    setSearchQuery("");
    if (next === "saved") {
      setHighlightedId(savedPrompts[0] ? savedPromptKey(savedPrompts[0]) : null);
    } else {
      setHighlightedId(entries[0]?.id ?? null);
    }
  };

  // Both listeners read entries, highlight and callbacks at event time, so they subscribe
  // once for the menu's lifetime instead of on every highlight change.
  const closeOnOutsidePointer = useEffectEvent((event: PointerEvent) => {
    const drawer = drawerRef.current;
    if (
      (drawer && event.composedPath().includes(drawer)) ||
      (isElementOfAnyWindow(event.target) &&
        event.target.closest('[data-prompt-stash-badge="true"]'))
    ) {
      return;
    }
    onClose();
  });

  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) return;
    const drawer = drawerRef.current;
    if (!drawer) return;
    const target = event.target;
    if (!isElementOfAnyWindow(target)) return;
    const isInSearch = target === searchInputRef.current;

    // Escape from any composer control (such as Stop voice input) closes the drawer, because
    // dictation leaves Escape to it; other keys stay with the composer's buttons.
    if (event.key === "Escape") {
      if (!stashDrawerTakesEscape(drawer, target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (isInSearch && searchQuery.length > 0) {
        setSearchQuery("");
        return;
      }
      onClose();
      const focusBeforeOpen = focusBeforeOpenRef.current;
      if (focusBeforeOpen?.isConnected) focusBeforeOpen.focus({ preventScroll: true });
      return;
    }
    if (
      target !== view.document.body &&
      !target.closest('[data-prompt-stash-badge="true"]') &&
      !drawer.contains(target) &&
      !composerFormRef.current?.querySelector(COMPOSER_TEXTBOX_SELECTOR)?.contains(target)
    ) {
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const itemCount =
        activeTab === "saved" ? filteredSavedPrompts.length : filteredStashEntries.length;
      if (itemCount === 0) return;
      if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      event.stopPropagation();
      const offset = event.key === "ArrowDown" ? 1 : -1;
      if (activeTab === "saved") {
        const currentKey = highlightedSavedEntry ? savedPromptKey(highlightedSavedEntry) : null;
        const currentIndex = filteredSavedPrompts.findIndex(
          (entry) => savedPromptKey(entry) === currentKey,
        );
        const normalizedIndex = currentIndex >= 0 ? currentIndex : offset === 1 ? -1 : 0;
        const nextIndex = (normalizedIndex + offset + itemCount) % itemCount;
        const nextEntry = filteredSavedPrompts[nextIndex];
        setHighlightedId(nextEntry ? savedPromptKey(nextEntry) : null);
        const nextButton = drawer.querySelectorAll<HTMLButtonElement>("[data-saved-prompt-insert]")[
          nextIndex
        ];
        nextButton?.scrollIntoView({ block: "nearest" });
        if (!isInSearch && drawer.contains(view.document.activeElement)) {
          nextButton?.focus({ preventScroll: true });
        }
      } else {
        const currentIndex = filteredStashEntries.findIndex(
          (entry) => entry.id === highlightedStashEntry?.id,
        );
        const normalizedIndex = currentIndex >= 0 ? currentIndex : offset === 1 ? -1 : 0;
        const nextIndex = (normalizedIndex + offset + itemCount) % itemCount;
        setHighlightedId(filteredStashEntries[nextIndex]?.id ?? null);
        const nextButton =
          drawer.querySelectorAll<HTMLButtonElement>("[data-stash-restore]")[nextIndex];
        nextButton?.scrollIntoView({ block: "nearest" });
        if (!isInSearch && drawer.contains(view.document.activeElement)) {
          nextButton?.focus({ preventScroll: true });
        }
      }
      return;
    }
    if (event.key === "Enter") {
      if (activeTab === "stashed") {
        if (
          event.shiftKey &&
          !event.altKey &&
          !event.metaKey &&
          !event.ctrlKey &&
          onInsertStashCopy
        ) {
          if (!highlightedStashEntry) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          suppressHeldKey("Enter", composerFormRef.current);
          onInsertStashCopy(highlightedStashEntry);
          return;
        }
        if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) {
          // A focused restore button would otherwise fire its native click.
          if (drawer.contains(target) && target.closest("[data-stash-restore]")) {
            event.preventDefault();
          }
          return;
        }
        // Enter on a restore button follows the highlight, which can move without focus.
        if (
          drawer.contains(target) &&
          target.closest("button[aria-label]:not([data-stash-restore])")
        ) {
          return;
        }
        if (!highlightedStashEntry) {
          if (isInSearch) {
            event.preventDefault();
            event.stopPropagation();
          }
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        suppressHeldKey("Enter", composerFormRef.current);
        onRestore(highlightedStashEntry);
        return;
      }

      if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) {
        if (drawer.contains(target) && target.closest("[data-saved-prompt-insert]")) {
          event.preventDefault();
        }
        return;
      }
      if (
        drawer.contains(target) &&
        target.closest("button[aria-label]:not([data-saved-prompt-insert])")
      ) {
        return;
      }
      if (!highlightedSavedEntry || !onInsertSavedPrompt) {
        if (isInSearch) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      suppressHeldKey("Enter", composerFormRef.current);
      onInsertSavedPrompt(highlightedSavedEntry);
      return;
    }
    if (
      !isInSearch &&
      event.key === "Backspace" &&
      (event.metaKey || event.ctrlKey) &&
      !event.shiftKey &&
      !event.altKey
    ) {
      if (activeTab === "stashed") {
        if (!highlightedStashEntry) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        suppressHeldKey("Backspace", composerFormRef.current);
        onDelete(highlightedStashEntry);
        return;
      }
      if (
        highlightedSavedEntry &&
        onDeleteSavedPrompt &&
        (highlightedSavedEntry.scope === "global" || props.canEditServerPrompts !== false)
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        suppressHeldKey("Backspace", composerFormRef.current);
        onDeleteSavedPrompt(highlightedSavedEntry);
      }
    }
  });

  const focusOnOpen = useEffectEvent(() => {
    const drawer = drawerRef.current;
    const active = view.document.activeElement as HTMLElement | null;
    if (!drawer || !active || active === view.document.body || drawer.contains(active)) return;
    // StrictMode replays this effect after focus has moved, so keep the first opener.
    if (typeof active.focus === "function" && !focusBeforeOpenRef.current) {
      focusBeforeOpenRef.current = active;
    }
    if (active.closest('[data-prompt-stash-badge="true"], [role="dialog"], [role="alertdialog"]')) {
      return;
    }
    const textbox = composerFormRef.current?.querySelector<HTMLElement>(COMPOSER_TEXTBOX_SELECTOR);
    if (textbox?.contains(active)) return;
    const disabledSelector =
      ':disabled, [aria-disabled="true"], [aria-readonly="true"], [contenteditable="false"]';
    if (textbox && !textbox.matches(disabledSelector)) textbox.focus({ preventScroll: true });
    if (!textbox?.contains(view.document.activeElement)) drawer.focus({ preventScroll: true });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the drawer's form, moves initial focus when opened from outside the composer and subscribes capture-phase listeners
  useEffect(() => {
    const drawer = drawerRef.current;
    if (drawer) drawerForms.set(drawer, composerFormRef);
    focusOnOpen();
    const onPointerDown = (event: PointerEvent) => closeOnOutsidePointer(event);
    const onKeyDown = (event: KeyboardEvent) => handleKeyDown(event);
    view.document.addEventListener("pointerdown", onPointerDown, true);
    view.addEventListener("keydown", onKeyDown, true);
    return () => {
      view.document.removeEventListener("pointerdown", onPointerDown, true);
      view.removeEventListener("keydown", onKeyDown, true);
    };
  }, [view]);

  return (
    <ComposerBanner.Root
      ref={drawerRef}
      tabIndex={-1}
      className="flex min-h-0 flex-col focus:outline-none after:shrink-0"
      data-composer-stash-drawer="true"
    >
      {hasSavedPromptsSupport ? (
        <ComposerBanner.Row>
          <ComposerBanner.Icon>
            <BookmarkIcon />
          </ComposerBanner.Icon>
          <ComposerBanner.Content className="gap-1">
            <div role="tablist" aria-label={gt`Prompt views`} className="flex items-center gap-1">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "stashed"}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium transition-colors",
                  activeTab === "stashed"
                    ? "bg-accent text-accent-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => switchTab("stashed")}
              >
                <span>{gt({ context: "noun, saved prompts set aside for later" })`Stash`}</span>
                <span className="tabular-nums opacity-75">{entries.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "saved"}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium transition-colors",
                  activeTab === "saved"
                    ? "bg-accent text-accent-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => switchTab("saved")}
              >
                <span>{gt({ context: "noun, permanent reusable prompts" })`Saved`}</span>
                <span className="tabular-nums opacity-75">{savedPrompts.length}</span>
              </button>
            </div>
          </ComposerBanner.Content>
          <ComposerBanner.Actions>
            {onCreateSavedPrompt ? (
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => onCreateSavedPrompt(props.hasComposerDraft === true)}
              >
                <PlusIcon aria-hidden />
                {props.hasComposerDraft ? <T>Save draft</T> : <T>New</T>}
              </Button>
            ) : null}
            <Button
              type="button"
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Close stash`}
              aria-expanded="true"
              onPointerDown={(event) => event.preventDefault()}
              onClick={onClose}
            >
              <ComposerBanner.ToggleIcon expanded />
            </Button>
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
      ) : (
        <ComposerBanner.Row
          render={<button type="button" />}
          aria-label={gt`Close stash`}
          aria-expanded="true"
          onPointerDown={(event) => event.preventDefault()}
          onClick={onClose}
        >
          <ComposerBanner.Icon>
            <BookmarkIcon />
          </ComposerBanner.Icon>
          <ComposerBanner.Content className="text-muted-foreground">
            {gt({ context: "noun, saved prompts set aside for later" })`Stash`}
          </ComposerBanner.Content>
          <ComposerBanner.Actions>
            <ComposerBanner.Count>{entries.length}</ComposerBanner.Count>
            <ComposerBanner.ToggleIcon expanded />
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
      )}

      {showSearchInput ? (
        <div className="flex items-center gap-1.5 border-b border-border/50 px-2.5 py-1">
          <SearchIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
          <input
            ref={searchInputRef}
            type="search"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.currentTarget.value)}
            placeholder={
              activeTab === "saved" ? gt`Filter saved prompts…` : gt`Filter stashed prompts…`
            }
            aria-label={
              activeTab === "saved" ? gt`Filter saved prompts` : gt`Filter stashed prompts`
            }
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
        </div>
      ) : null}

      <ComposerBanner.Scroll className="flex flex-col">
        {activeTab === "saved" ? (
          <ComposerBanner.Children render={<ul role="list" />} aria-label={gt`Saved prompts`}>
            {filteredSavedPrompts.length === 0 ? (
              <ComposerBanner.Row render={<li />}>
                <ComposerBanner.Icon />
                <ComposerBanner.Content className="text-muted-foreground">
                  {searchQuery.length > 0 ? (
                    <T>No saved prompts match that filter.</T>
                  ) : (
                    <T>
                      No saved prompts yet. Save reusable prompts globally or per project, then
                      insert them here or by typing <code className="font-mono">:shortcut</code>.
                    </T>
                  )}
                </ComposerBanner.Content>
              </ComposerBanner.Row>
            ) : (
              filteredSavedPrompts.map((entry) => {
                const key = savedPromptKey(entry);
                const isHighlighted =
                  highlightedSavedEntry !== undefined &&
                  savedPromptKey(highlightedSavedEntry) === key;
                const preview = savedPromptPreview(entry.prompt.content);
                const canModify = entry.scope === "global" || props.canEditServerPrompts !== false;
                const ScopeIcon =
                  entry.scope === "project"
                    ? FolderIcon
                    : entry.scope === "environment"
                      ? ServerIcon
                      : GlobeIcon;
                const scopeLabel =
                  entry.scope === "project"
                    ? gt`Project`
                    : entry.scope === "environment"
                      ? gt`Shared`
                      : gt`Global`;
                return (
                  <ComposerBanner.Row
                    render={<li />}
                    key={key}
                    data-saved-prompt-entry={key}
                    data-highlighted={isHighlighted || undefined}
                    className={cn(
                      "group relative rounded-sm",
                      isHighlighted &&
                        "bg-accent text-accent-foreground forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2",
                    )}
                    onMouseMove={() => {
                      if (highlightedId !== key) setHighlightedId(key);
                    }}
                    onFocus={() => setHighlightedId(key)}
                  >
                    <ComposerBanner.Icon>
                      {entry.prompt.pinned ? <PinIcon className="text-primary" /> : <ScopeIcon />}
                    </ComposerBanner.Icon>
                    <ComposerBanner.Content>
                      <button
                        type="button"
                        className="flex min-w-0 flex-1 cursor-pointer items-baseline gap-1.5 truncate text-start text-foreground/90 outline-none before:absolute before:inset-0 before:rounded-sm focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring"
                        data-saved-prompt-insert={key}
                        aria-label={gt`Insert saved prompt: ${{ title: entry.prompt.title }}`}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => onInsertSavedPrompt?.(entry)}
                      >
                        <span className="shrink-0 font-medium" dir="auto">
                          {entry.prompt.title}
                        </span>
                        {entry.prompt.slug ? (
                          <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                            :{entry.prompt.slug}
                          </span>
                        ) : null}
                        <span
                          className="min-w-0 truncate text-muted-foreground"
                          dir={markdownProseDirection(preview, { flatten: true })}
                        >
                          {preview}
                        </span>
                      </button>
                    </ComposerBanner.Content>
                    <ComposerBanner.Actions>
                      <span className="shrink-0 rounded bg-muted/70 px-1 py-0.5 text-3xs text-muted-foreground max-sm:hidden">
                        {scopeLabel}
                      </span>
                      {onTogglePinSavedPrompt && canModify ? (
                        <span
                          className={cn(
                            "z-10",
                            !entry.prompt.pinned &&
                              "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
                          )}
                        >
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost-muted"
                            aria-label={
                              entry.prompt.pinned ? gt`Unpin saved prompt` : gt`Pin saved prompt`
                            }
                            onPointerDown={(event) => event.preventDefault()}
                            onClick={() => onTogglePinSavedPrompt(entry)}
                          >
                            <PinIcon aria-hidden />
                          </Button>
                        </span>
                      ) : null}
                      {onEditSavedPrompt && canModify ? (
                        <span className="z-10 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost-muted"
                            aria-label={gt`Edit saved prompt`}
                            onPointerDown={(event) => event.preventDefault()}
                            onClick={() => onEditSavedPrompt(entry)}
                          >
                            <PencilIcon aria-hidden />
                          </Button>
                        </span>
                      ) : null}
                      {onDeleteSavedPrompt && canModify ? (
                        <ComposerBanner.Dismiss
                          className="z-10"
                          aria-label={gt`Delete saved prompt`}
                          onPointerDown={(event) => event.preventDefault()}
                          onClick={() => onDeleteSavedPrompt(entry)}
                        />
                      ) : null}
                    </ComposerBanner.Actions>
                  </ComposerBanner.Row>
                );
              })
            )}
          </ComposerBanner.Children>
        ) : (
          <ComposerBanner.Children render={<ul role="list" />} aria-label={gt`Stashed prompts`}>
            {filteredStashEntries.length === 0 ? (
              <ComposerBanner.Row render={<li />}>
                <ComposerBanner.Icon />
                <ComposerBanner.Content className="text-muted-foreground">
                  {searchQuery.length > 0 ? (
                    <T>No stashed prompts match that filter.</T>
                  ) : (
                    <>
                      <T>Nothing stashed yet.</T>
                      {stashShortcutLabel ? (
                        <>
                          {" "}
                          <T>
                            Press <Var>{stashShortcutLabel}</Var> with a prompt in the composer to
                            stash it.
                          </T>
                        </>
                      ) : null}
                    </>
                  )}
                </ComposerBanner.Content>
              </ComposerBanner.Row>
            ) : (
              filteredStashEntries.map((entry) => {
                const { text: snippet, direction } = stashEntrySnippet(entry, m, modelKeys);
                return (
                  <ComposerBanner.Row
                    render={<li />}
                    key={entry.id}
                    data-stash-entry={entry.id}
                    data-highlighted={highlightedStashEntry?.id === entry.id || undefined}
                    className={cn(
                      "group relative rounded-sm",
                      highlightedStashEntry?.id === entry.id &&
                        "bg-accent text-accent-foreground forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2",
                    )}
                    onMouseMove={() => {
                      if (highlightedId !== entry.id) setHighlightedId(entry.id);
                    }}
                    onFocus={() => setHighlightedId(entry.id)}
                  >
                    <ComposerBanner.Icon>
                      <FileTextIcon />
                    </ComposerBanner.Icon>
                    <ComposerBanner.Content>
                      <button
                        type="button"
                        className="min-w-0 flex-1 cursor-pointer truncate text-start text-foreground/80 outline-none before:absolute before:inset-0 before:rounded-sm focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring"
                        data-stash-restore={entry.id}
                        dir={direction}
                        aria-label={gt`Restore stashed prompt: ${{ snippet }}`}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => onRestore(entry)}
                      >
                        {snippet}
                      </button>
                    </ComposerBanner.Content>
                    <ComposerBanner.Actions>
                      {entry.pendingImageCount ? (
                        <span className="shrink-0 text-muted-foreground">
                          {gt`${plural(
                            { count: entry.pendingImageCount },
                            {
                              one: part`saving ${{ count: entry.pendingImageCount }} image…`,
                              other: part`saving ${{ count: entry.pendingImageCount }} images…`,
                            },
                          )}`}
                        </span>
                      ) : missingImageCount(entry) > 0 ? (
                        <span className="shrink-0 text-warning-foreground">
                          {gt`${plural(
                            { count: missingImageCount(entry) },
                            {
                              one: part`${{ count: missingImageCount(entry) }} image dropped`,
                              other: part`${{ count: missingImageCount(entry) }} images dropped`,
                            },
                          )}`}
                        </span>
                      ) : null}
                      {entry.attachments.length > 0 ? (
                        <span className="flex shrink-0 items-center -space-x-1.5">
                          {entry.attachments.slice(0, 3).map((attachment) => (
                            <img
                              key={attachment.id}
                              src={attachment.dataUrl}
                              alt=""
                              aria-hidden="true"
                              className="size-4 rounded border border-border/70 object-cover"
                            />
                          ))}
                        </span>
                      ) : null}
                      {(entry.files?.length ?? 0) > 0 ? (
                        <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
                          <FileIcon className="size-3" aria-hidden />
                          {entry.files!.length}
                        </span>
                      ) : null}
                      <time
                        dateTime={entry.createdAt}
                        className="shrink-0 text-muted-foreground tabular-nums max-sm:hidden"
                      >
                        <RelativeTime timestamp={entry.createdAt} />
                      </time>
                      {onInsertStashCopy && (entry.files?.length ?? 0) === 0 ? (
                        <span className="z-10 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost-muted"
                            title={gt`Insert copy without removing (Shift+Enter)`}
                            aria-label={gt`Insert copy without removing`}
                            onPointerDown={(event) => event.preventDefault()}
                            onClick={() => onInsertStashCopy(entry)}
                          >
                            <CopyPlusIcon aria-hidden />
                          </Button>
                        </span>
                      ) : null}
                      {onPromoteStashEntry && entry.prompt.trim().length > 0 ? (
                        <span className="z-10 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost-muted"
                            title={gt`Save permanently`}
                            aria-label={gt`Save stashed prompt permanently`}
                            onPointerDown={(event) => event.preventDefault()}
                            onClick={() => onPromoteStashEntry(entry)}
                          >
                            <BookmarkPlusIcon aria-hidden />
                          </Button>
                        </span>
                      ) : null}
                      <ComposerBanner.Dismiss
                        className="z-10"
                        aria-label={gt`Delete stashed prompt`}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => onDelete(entry)}
                      />
                    </ComposerBanner.Actions>
                  </ComposerBanner.Row>
                );
              })
            )}
          </ComposerBanner.Children>
        )}
      </ComposerBanner.Scroll>
    </ComposerBanner.Root>
  );
});
