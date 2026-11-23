import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import { m, onLocaleChange } from "../i18n/messages.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopWindow from "./DesktopWindow.ts";

export class DesktopTray extends Context.Service<
  DesktopTray,
  {
    readonly configure: Effect.Effect<void>;
    readonly sync: (enabled: boolean) => Effect.Effect<void>;
    readonly destroy: Effect.Effect<void>;
  }
>()("@t3tools/desktop/window/DesktopTray") {}

function resolveTrayIcon(
  platform: NodeJS.Platform,
  iconPaths: DesktopAssets.DesktopIconPaths,
): Electron.NativeImage {
  const preferredPath =
    platform === "win32"
      ? Option.orElse(iconPaths.ico, () => iconPaths.png)
      : Option.orElse(iconPaths.png, () => iconPaths.ico);
  if (Option.isNone(preferredPath)) {
    return Electron.nativeImage.createEmpty();
  }
  const image = Electron.nativeImage.createFromPath(preferredPath.value);
  if (image.isEmpty()) return image;
  if (platform === "darwin" || !preferredPath.value.endsWith(".ico")) {
    return image.resize({ width: 16, height: 16 });
  }
  return image;
}

/** @public */
export const make = Effect.gen(function* () {
  const assets = yield* DesktopAssets.DesktopAssets;
  const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
  const desktopState = yield* DesktopState.DesktopState;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const electronApp = yield* ElectronApp.ElectronApp;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;

  const trayRef = yield* Ref.make<Electron.Tray | null>(null);
  const context = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(context);
  let localeListenerRegistered = false;

  const runActivate = () => {
    void runPromise(desktopWindow.activate.pipe(Effect.ignore));
  };

  const runQuit = () => {
    void runPromise(electronApp.quit);
  };

  const buildContextMenu = () =>
    Electron.Menu.buildFromTemplate([
      {
        label: m(msg("Show App")),
        click: runActivate,
      },
      { type: "separator" },
      {
        label: m(msg("Exit")),
        click: runQuit,
      },
    ]);

  const refreshContextMenu = Effect.gen(function* () {
    const tray = yield* Ref.get(trayRef);
    if (tray === null || tray.isDestroyed()) return;
    yield* Effect.sync(() => {
      tray.setContextMenu(buildContextMenu());
    });
  });

  const destroyTray = Effect.gen(function* () {
    const tray = yield* Ref.getAndSet(trayRef, null);
    if (tray !== null && !tray.isDestroyed()) {
      yield* Effect.sync(() => {
        tray.destroy();
      });
    }
  }).pipe(Effect.withSpan("desktop.tray.destroy"));

  const sync = Effect.fn("desktop.tray.sync")(function* (enabled: boolean) {
    yield* Ref.set(desktopState.minimizeToTrayOnClose, enabled);
    if (!enabled) {
      yield* destroyTray;
      return;
    }
    const existing = yield* Ref.get(trayRef);
    if (existing !== null && !existing.isDestroyed()) {
      yield* refreshContextMenu;
      return;
    }
    const iconPaths = yield* assets.iconPaths;
    const tray = yield* Effect.sync(() => {
      const created = new Electron.Tray(resolveTrayIcon(environment.platform, iconPaths));
      created.setToolTip(environment.displayName);
      created.setContextMenu(buildContextMenu());
      created.on("click", runActivate);
      return created;
    });
    yield* Ref.set(trayRef, tray);
  });

  const configure = Effect.gen(function* () {
    const persisted = yield* clientSettings.get.pipe(Effect.orElseSucceed(() => Option.none()));
    const enabled = Option.match(persisted, {
      onNone: () => false,
      onSome: (settings) => settings.minimizeToTrayOnClose,
    });
    yield* sync(enabled);
    if (!localeListenerRegistered) {
      localeListenerRegistered = true;
      onLocaleChange(() => {
        void runPromise(refreshContextMenu);
      });
    }
  }).pipe(Effect.withSpan("desktop.tray.configure"));

  return DesktopTray.of({
    configure,
    sync,
    destroy: destroyTray,
  });
});

export const layer = Layer.effect(DesktopTray, make);
