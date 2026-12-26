import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { getMessages, msg, plural, part } from "gt-react";

import { ensureClientSettingsHydrated, getClientSettings } from "~/hooks/useSettings";

import { requestConfirmDialog } from "~/confirmDialog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { terminalEnvironment } from "~/state/terminal";

const pendingConfirmations = new Map<Window, number>();

/** Whether a terminal-close action is waiting on settings or user confirmation. */
export function isTerminalCloseConfirmPending(view: Window): boolean {
  return pendingConfirmations.has(view);
}

export async function resolveRunningTerminalIdsForClose(input: {
  readonly threadRef: ScopedThreadRef;
  readonly terminalIds: readonly string[];
  readonly knownRunningTerminalIds: readonly string[];
}): Promise<readonly string[]> {
  if (input.terminalIds.length === 0) return [];
  const knownSet = new Set(input.knownRunningTerminalIds);
  if (input.terminalIds.every((id) => knownSet.has(id))) {
    return input.terminalIds;
  }
  const command = terminalEnvironment.runningSubprocesses;
  if (!command) {
    return input.terminalIds.filter((id) => knownSet.has(id));
  }
  try {
    await ensureClientSettingsHydrated();
    if (!getClientSettings().confirmTerminalClose) {
      return [];
    }
  } catch {
    // If settings cannot be read, still check live subprocesses before deciding.
  }
  try {
    const result = await runAtomCommand(appAtomRegistry, command, {
      environmentId: input.threadRef.environmentId,
      input: {
        threadId: input.threadRef.threadId,
        terminalIds: [...input.terminalIds],
      },
    });
    if (result._tag === "Success") {
      const liveSet = new Set(result.value.terminalIds);
      return input.terminalIds.filter((id) => liveSet.has(id));
    }
  } catch {
    // Fall back to the last known metadata if live inspection is unavailable.
  }
  return input.terminalIds.filter((id) => knownSet.has(id));
}

export async function confirmTerminalClose(
  labels: readonly [string, ...string[]],
  view: Window,
): Promise<boolean> {
  const m = await getMessages();
  pendingConfirmations.set(view, (pendingConfirmations.get(view) ?? 0) + 1);
  try {
    let shouldConfirm = true;
    try {
      await ensureClientSettingsHydrated();
      shouldConfirm = getClientSettings().confirmTerminalClose;
    } catch {
      // If saved settings cannot be read, keep the destructive confirmation.
    }
    if (view.closed) return false;
    if (!shouldConfirm) return true;
    return (
      (await requestConfirmDialog(
        labels.length === 1
          ? [
              m(msg`Close terminal "${{ label: labels[0] }}"?`),
              m(msg("This stops the running process and clears its history.")),
            ].join("\n")
          : [
              m(
                msg`Close ${plural(
                  { count: labels.length },
                  {
                    one: part`${{ count: labels.length }} terminal`,
                    other: part`${{ count: labels.length }} terminals`,
                  },
                )}?`,
              ),
              m(
                msg`This stops their running processes and clears their histories: ${{ labels: labels.map((label) => `"${label}"`).join(", ") }}.`,
              ),
            ].join("\n"),
        { variant: "destructive" },
        view,
      )) ?? false
    );
  } catch {
    return false;
  } finally {
    const remaining = pendingConfirmations.get(view)! - 1;
    if (remaining === 0) pendingConfirmations.delete(view);
    else pendingConfirmations.set(view, remaining);
  }
}
