import { useGT } from "gt-react";
import { BookmarkIcon } from "lucide-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { ComposerBanner } from "./ComposerBanner";

export const ComposerStashBadge = memo(function ComposerStashBadge(props: {
  count: number;
  savedCount?: number;
  menuOpen: boolean;
  /** Bumped per stash; each new key replays the pulse. 0 means never pulsed. */
  pulseKey: number;
  onToggleMenu: () => void;
}) {
  const gt = useGT();
  const savedCount = props.savedCount ?? 0;
  if (props.count === 0 && savedCount === 0) return null;
  const showingPromptsOnly = props.count === 0 && savedCount > 0;
  const displayCount = showingPromptsOnly ? savedCount : props.count;
  const pulsed = props.pulseKey > 0;
  const count = (
    <ComposerBanner.Count
      // Remounting the count per stash restarts its CSS pulse; no timer has to end it.
      key={`${showingPromptsOnly ? "saved" : "stash"}:${props.pulseKey}`}
      className={cn(
        "text-muted-foreground",
        pulsed &&
          !showingPromptsOnly &&
          "animate-stash-pulse-count transition-[opacity,translate] duration-180 ease-out starting:translate-y-0.5 starting:opacity-0 motion-reduce:transition-none",
      )}
    >
      {displayCount}
    </ComposerBanner.Count>
  );

  return (
    <ComposerBanner.Root
      density="comfortable"
      width="content"
      data-composer-shoulder-tab
      className="ml-auto"
    >
      <ComposerBanner.Row
        render={<button type="button" />}
        data-prompt-stash-badge="true"
        aria-label={
          showingPromptsOnly
            ? gt`Saved prompts: ${{ count: savedCount }}. Open prompts.`
            : gt`Stashed prompts: ${{ count: props.count }}. Open stash.`
        }
        aria-expanded={props.menuOpen}
        className={cn(
          "transition-colors duration-200",
          props.menuOpen && "pointer-events-none",
          props.menuOpen ? "text-foreground" : "text-muted-foreground hover:text-foreground",
          // The button keeps its identity (focus, hover) across stashes. Swapping between two
          // identical keyframes restarts the row's animation instead.
          pulsed &&
            !showingPromptsOnly &&
            (props.pulseKey % 2 === 0 ? "animate-stash-pulse-row-alt" : "animate-stash-pulse-row"),
        )}
        onPointerDown={(event) => event.preventDefault()}
        onClick={props.onToggleMenu}
      >
        <ComposerBanner.Icon>
          <BookmarkIcon />
        </ComposerBanner.Icon>
        <ComposerBanner.Content>
          {showingPromptsOnly
            ? gt({ context: "noun, permanent reusable prompts" })`Prompts`
            : gt({ context: "noun, saved prompts set aside for later" })`Stash`}
        </ComposerBanner.Content>
        <ComposerBanner.Actions>{count}</ComposerBanner.Actions>
      </ComposerBanner.Row>
    </ComposerBanner.Root>
  );
});
