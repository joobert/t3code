import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages } from "gt-react";
import { useState, type KeyboardEvent } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { InlineButton } from "../ui/button";
import { toastManager } from "../ui/toast";

const stopRowToggle = (event: KeyboardEvent<HTMLElement>) => event.stopPropagation();

export function McpServerOffAction({
  environmentId,
  instanceId,
  server,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly server: string;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const allowed = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const off = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
    (settings) =>
      settings?.providerInstances[instanceId]?.disabledMcpServers?.includes(server) ?? false,
  );
  const mutate = useAtomCommand(serverEnvironment.mutateProviderInstance, { reportFailure: false });
  const [pending, setPending] = useState(false);
  if (!allowed) return null;
  if (off) {
    return (
      <span className="shrink-0 text-sm text-muted-foreground">
        <T>Turned off</T>
      </span>
    );
  }

  const turnOff = async () => {
    setPending(true);
    const result = await mutate({
      environmentId,
      input: {
        patch: {},
        providerInstanceMutation: {
          operation: "setMcpServerEnabled",
          instanceId,
          server,
          enabled: false,
        },
      },
    });
    setPending(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Couldn't turn off ${{ server }}`,
        description: formatEnvironmentQueryError(result.cause, resolve),
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`${{ server }} is off for new threads`,
      description: gt`Turn it back on in this provider's settings.`,
    });
  };

  return (
    <InlineButton
      aria-label={gt`Turn off ${{ server }} in T3 Code`}
      disabled={pending}
      onClick={(event) => {
        event.stopPropagation();
        void turnOff();
      }}
      onKeyDown={stopRowToggle}
    >
      <T>Turn off</T>
    </InlineButton>
  );
}
