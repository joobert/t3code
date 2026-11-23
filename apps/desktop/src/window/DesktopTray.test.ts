import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

const electronState = vi.hoisted(() => ({
  createdTrays: [] as Array<{
    tooltip: string;
    menu: Array<{ label?: string; click?: () => void }>;
    listeners: Map<string, Array<() => void>>;
    destroyed: boolean;
  }>,
}));

vi.mock("electron", () => {
  class MockTray {
    readonly state = {
      tooltip: "",
      menu: [] as Array<{ label?: string; click?: () => void }>,
      listeners: new Map<string, Array<() => void>>(),
      destroyed: false,
    };

    constructor() {
      electronState.createdTrays.push(this.state);
    }

    setToolTip(tooltip: string) {
      this.state.tooltip = tooltip;
    }

    setContextMenu(menu: Array<{ label?: string; click?: () => void }>) {
      this.state.menu = menu;
    }

    on(event: string, listener: () => void) {
      const existing = this.state.listeners.get(event) ?? [];
      existing.push(listener);
      this.state.listeners.set(event, existing);
    }

    isDestroyed() {
      return this.state.destroyed;
    }

    destroy() {
      this.state.destroyed = true;
    }
  }

  return {
    Tray: MockTray,
    Menu: {
      buildFromTemplate: (template: Array<{ label?: string; click?: () => void }>) => template,
    },
    nativeImage: {
      createEmpty: () => ({ isEmpty: () => true, resize: () => ({ isEmpty: () => true }) }),
      createFromPath: () => ({ isEmpty: () => false, resize: () => ({ isEmpty: () => false }) }),
    },
  };
});

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopTray from "./DesktopTray.ts";
import * as DesktopWindow from "./DesktopWindow.ts";

describe("DesktopTray", () => {
  it.effect("creates a tray icon with Show App and Exit menu items and left-click restore", () =>
    Effect.gen(function* () {
      electronState.createdTrays.length = 0;
      const events: string[] = [];

      const layer = DesktopTray.layer.pipe(
        Layer.provideMerge(DesktopState.layer),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(DesktopAssets.DesktopAssets, {
              iconPaths: Effect.succeed({
                ico: Option.none(),
                icns: Option.none(),
                png: Option.none(),
              }),
              resolveResourcePath: () => Effect.succeedNone,
            }),
            DesktopClientSettings.layerTest(
              Option.some({ ...DEFAULT_CLIENT_SETTINGS, minimizeToTrayOnClose: true }),
            ),
            Layer.succeed(DesktopWindow.DesktopWindow, {
              activate: Effect.sync(() => {
                events.push("activate");
              }),
            } as unknown as DesktopWindow.DesktopWindow["Service"]),
            Layer.succeed(ElectronApp.ElectronApp, {
              quit: Effect.sync(() => {
                events.push("quit");
              }),
            } as unknown as ElectronApp.ElectronApp["Service"]),
            Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
              platform: "win32",
              displayName: "T3 Code",
            } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const tray = yield* DesktopTray.DesktopTray;
        const state = yield* DesktopState.DesktopState;

        yield* tray.configure;
        assert.isTrue(yield* Ref.get(state.minimizeToTrayOnClose));
        assert.equal(electronState.createdTrays.length, 1);

        const instance = electronState.createdTrays[0]!;
        assert.equal(instance.tooltip, "T3 Code");
        assert.deepEqual(
          instance.menu.map((item) => item.label ?? (item as { type?: string }).type),
          ["Show App", "separator", "Exit"],
        );

        for (const listener of instance.listeners.get("click") ?? []) {
          listener();
        }
        instance.menu[0]?.click?.();
        instance.menu[2]?.click?.();
        yield* Effect.yieldNow;
        assert.deepEqual(events, ["activate", "activate", "quit"]);

        yield* tray.sync(false);
        assert.isFalse(yield* Ref.get(state.minimizeToTrayOnClose));
        assert.isTrue(instance.destroyed);
      }).pipe(Effect.provide(layer));
    }),
  );
});
