import { RegistryProvider } from "@effect/atom-react";
import { formatComposerModelMention } from "@t3tools/client-runtime/composer-model-mentions";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useRef, useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { Dialog, DialogPopup } from "../ui/dialog";
import { ComposerStashMenu, stashEntrySnippet } from "./ComposerStashMenu";
import { modelMentionKey, modelMentionKeysAtom } from "./ModelMentionChip";

function Composer({
  dialog = false,
  disabled = false,
  initialOpen = true,
}: {
  dialog?: boolean;
  disabled?: boolean;
  initialOpen?: boolean;
}) {
  const composerFormRef = useRef<HTMLFormElement>(null);
  const [entries, setEntries] = useState(
    ["first", "second"].map((id) => ({
      id,
      createdAt: "2026-10-01T00:00:00.000Z",
      prompt: `${id} prompt`,
      attachments: [],
      droppedImageNames: [],
    })),
  );
  const [draft, setDraft] = useState("Unsent draft");
  const [open, setOpen] = useState(initialOpen);
  const [dialogOpen, setDialogOpen] = useState(dialog);
  const [answer, setAnswer] = useState<string | null>(null);
  return (
    <div
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === "s") {
          event.preventDefault();
          setOpen(true);
        }
      }}
    >
      <div tabIndex={-1} role="region" aria-label="Message timeline">
        <button type="button">Fork from this response</button>
      </div>
      <form ref={composerFormRef}>
        <textarea
          aria-label="Message"
          disabled={disabled}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button type="button" onClick={() => setAnswer("Continue")}>
          Continue
        </button>
        <p role="status">{answer ? `Selected: ${answer}` : "Choose an answer"}</p>
      </form>
      <input aria-label="Search threads" />
      <button
        type="button"
        data-prompt-stash-badge="true"
        aria-label={`Stashed prompts: ${entries.length}. Open stash.`}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => setOpen((current) => !current)}
      >
        Open stash
      </button>
      {open && (
        <ComposerStashMenu
          composerFormRef={composerFormRef}
          entries={entries}
          stashShortcutLabel="Ctrl+S"
          onRestore={(entry) => {
            setDraft(entry.prompt);
            setEntries((current) => current.filter(({ id }) => id !== entry.id));
            setOpen(false);
          }}
          onDelete={(entry) => {
            setEntries((current) => current.filter(({ id }) => id !== entry.id));
            if (entries.length === 1) setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      )}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogPopup aria-label="Command palette">
          <input aria-label="Search commands" />
        </DialogPopup>
      </Dialog>
    </div>
  );
}

const editor = () => page.getByRole("textbox", { name: "Message" });
const stash = () => page.getByRole("list", { name: "Stashed prompts" });
const press = (keys: string) => userEvent.keyboard(keys);
const focus = (element: Element) => act(async () => (element as HTMLElement).focus());

it("restores the highlighted prompt on Enter from the stash badge while keeping drawer button Enter native", async () => {
  await using _screen = await render(<Composer initialOpen={false} />);
  const badge = page.getByRole("button", { name: /Open stash/ }).element();
  await focus(badge);
  await press("{Enter}");
  await expect.element(stash()).toBeInTheDocument();

  await press("{ArrowDown}{Enter}");
  await expect.element(editor()).toHaveValue("second prompt");
  await expect.element(stash()).not.toBeInTheDocument();

  await focus(badge);
  await press("{Enter}");
  await expect.element(stash()).toBeInTheDocument();
  await focus(page.getByRole("button", { name: "Delete stashed prompt" }).element());
  await press("{Enter}");
  await expect.element(stash()).not.toBeInTheDocument();
  await expect.element(editor()).toHaveValue("second prompt");
});

it("ignores Shift and Alt on Mod+Backspace while still deleting on plain Mod+Backspace", async () => {
  await using _screen = await render(<Composer />);
  await focus(editor().element());

  for (const chord of [
    "{Control>}{Shift>}{Backspace}{/Shift}{/Control}",
    "{Meta>}{Alt>}{Backspace}{/Alt}{/Meta}",
  ]) {
    await press(chord);
    await expect.element(stash().getByText("first prompt")).toBeVisible();
    await expect.element(stash().getByText("second prompt")).toBeVisible();
  }

  await press("{Control>}{Backspace}{/Control}");
  await expect.element(stash().getByText("first prompt")).not.toBeInTheDocument();
  await expect.element(stash().getByText("second prompt")).toBeVisible();

  await press("{Meta>}{Backspace}{/Meta}");
  await expect.element(stash()).not.toBeInTheDocument();
});

it("keeps a stashed Arabic prompt right-to-left when it holds a tilde-fenced code block", () => {
  const snippet = stashEntrySnippet({
    id: "arabic",
    createdAt: "2026-10-01T00:00:00.000Z",
    prompt:
      "تحقق:\n~~~\nconst total = items.map(x => x.price).filter(Boolean);\nconsole.log(total)\n~~~\nهل يعمل؟",
    attachments: [],
    droppedImageNames: [],
  });
  expect(snippet.text).toMatch(/^تحقق: ~~~ const total/);
  expect(snippet.direction).toBe("rtl");
});

it("shows a listed model mention in a stashed prompt as its slug and leaves other text alone", async () => {
  const environmentId = EnvironmentId.make("stash-models");
  await using _screen = await render(
    <RegistryProvider
      initialValues={[
        [
          modelMentionKeysAtom(environmentId),
          new Set([
            modelMentionKey("codex", "gpt-6.1"),
            modelMentionKey("opencode", "anthropic/opus"),
          ]),
        ],
      ]}
    >
      <ComposerStashMenu
        environmentId={environmentId}
        composerFormRef={{ current: null }}
        entries={[
          {
            id: "models",
            createdAt: "2026-10-01T00:00:00.000Z",
            prompt: `Compare ${formatComposerModelMention("codex", "gpt-6.1")} with (${formatComposerModelMention("opencode", "anthropic/opus")}). on data model:a/b`,
            attachments: [],
            droppedImageNames: [],
          },
        ]}
        stashShortcutLabel={null}
        onRestore={() => {}}
        onDelete={() => {}}
        onClose={() => {}}
      />
    </RegistryProvider>,
  );
  await expect
    .element(stash().getByRole("button", { name: /Compare/ }))
    .toHaveTextContent("Compare gpt-6.1 with (anthropic/opus). on data model:a/b");
});

it("supports Stash and Saved tabs, Shift+Enter copy-insert, promote, and non-destructive saved prompt insert", async () => {
  const insertedSaved: string[] = [];
  const copiedStashes: string[] = [];
  const promotedStashes: string[] = [];
  const poppedStashes: string[] = [];
  function Harness() {
    const formRef = useRef<HTMLFormElement>(null);
    return (
      <form ref={formRef}>
        <textarea aria-label="Message" />
        <ComposerStashMenu
          composerFormRef={formRef}
          entries={[
            {
              id: "temp-1",
              createdAt: "2026-10-01T00:00:00.000Z",
              prompt: "Temporary draft",
              attachments: [],
              droppedImageNames: [],
            },
          ]}
          savedPrompts={[
            {
              scope: "project",
              prompt: {
                id: "saved-1",
                title: "Review checklist",
                slug: "review",
                content: "Check types, tests, and edge cases.",
                pinned: true,
                createdAt: "2026-10-01T00:00:00.000Z",
                updatedAt: "2026-10-01T00:00:00.000Z",
              },
            },
          ]}
          stashShortcutLabel="Ctrl+S"
          onRestore={(entry) => poppedStashes.push(entry.id)}
          onInsertStashCopy={(entry) => copiedStashes.push(entry.id)}
          onPromoteStashEntry={(entry) => promotedStashes.push(entry.id)}
          onInsertSavedPrompt={(entry) => insertedSaved.push(entry.prompt.id)}
          onDelete={() => {}}
          onClose={() => {}}
        />
      </form>
    );
  }

  await using _screen = await render(<Harness />);
  await focus(editor().element());
  await press("{Shift>}{Enter}{/Shift}");
  expect(copiedStashes).toEqual(["temp-1"]);
  expect(poppedStashes).toEqual([]);

  await userEvent.click(page.getByRole("button", { name: "Save stashed prompt permanently" }));
  expect(promotedStashes).toEqual(["temp-1"]);

  await userEvent.click(page.getByRole("tab", { name: /Saved/ }));
  const savedList = page.getByRole("list", { name: "Saved prompts" });
  await expect.element(savedList.getByText("Review checklist")).toBeVisible();
  await userEvent.click(
    savedList.getByRole("button", { name: /Insert saved prompt: Review checklist/ }),
  );
  expect(insertedSaved).toEqual(["saved-1"]);
  await expect.element(savedList.getByText("Review checklist")).toBeVisible();
});
