import type { ScopedThreadRef } from "@t3tools/contracts";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { msg, plural, part } from "gt-react";

import { ensureClientSettingsHydrated, getClientSettings } from "~/hooks/useSettings";
import { m } from "~/i18n/messages";
import { readLocalApi } from "~/localApi";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { terminalEnvironment } from "~/state/terminal";

let pendingConfirmations = 0;

/** Whether a terminal-close action is waiting on settings or user confirmation. */
export function isTerminalCloseConfirmPending(): boolean {
  return pendingConfirmations > 0;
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
): Promise<boolean> {
  const localApi = readLocalApi();
  if (!localApi) return true;
  pendingConfirmations += 1;
  try {
    let shouldConfirm = true;
    try {
      await ensureClientSettingsHydrated();
      shouldConfirm = getClientSettings().confirmTerminalClose;
    } catch {
      // If saved settings cannot be read, keep the destructive confirmation.
    }
    if (!shouldConfirm) return true;
    return await localApi.dialogs.confirm(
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
    );
  } catch {
    return false;
  } finally {
    pendingConfirmations -= 1;
  }
}
