import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  makeAntigravityUsageProbe,
  parseAntigravityUsageOutput,
} from "./antigravityUsageLimits.ts";

// Trimmed from a real `agy -p /usage --output-format json` run.
const USAGE_OUTPUT = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  num_turns: 0,
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.75,
              reset_time: "2026-12-08T07:13:00Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0.5,
              reset_time: "2026-12-01T17:13:00Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
          ],
        },
      ],
    },
  },
});

const AUTH_PROMPT =
  "Authentication required. Please visit the URL to log in:\n  https://accounts.google.com/o/oauth2/auth?state=x\n\nWaiting for authentication (timeout 60s)...\n";

const fakeAgy = (
  stdout: Stream.Stream<Uint8Array>,
  stderr: Stream.Stream<Uint8Array> = Stream.empty,
) => {
  const spawned: Array<ChildProcess.StandardCommand> = [];
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.sync(() => {
      spawned.push(command as ChildProcess.StandardCommand);
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout,
        stderr,
        all: stdout,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  return { spawned, spawner };
};

const text = (value: string) => Stream.make(new TextEncoder().encode(value));

const runProbe = (input: {
  readonly stdout: Stream.Stream<Uint8Array>;
  readonly stderr?: Stream.Stream<Uint8Array>;
  readonly signedIn?: boolean;
  readonly authMethod?: "oauth-personal" | "gemini-api-key";
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const profileDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-usage-" });
    if (input.signedIn !== false) {
      yield* fs.makeDirectory(path.join(profileDirectory, "antigravity-acp"));
      yield* fs.writeFileString(
        path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token"),
        '{"token":"t3"}',
      );
    }
    const agy = fakeAgy(input.stdout, input.stderr);
    const usage = yield* makeAntigravityUsageProbe({
      profileDirectory,
      authMethod: input.authMethod ?? "oauth-personal",
      executablePath: Effect.succeed("/opt/agy"),
      environment: { PATH: "/usr/bin", GEMINI_API_KEY: "key", HOME: "/home/me" },
    }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, agy.spawner));
    const limits = yield* usage.probe;
    const home = path.join(profileDirectory, "usage-cli");
    const copiedSignIn = path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token");
    const copied = (yield* fs.exists(copiedSignIn))
      ? yield* fs.readFileString(copiedSignIn)
      : undefined;
    return { limits, spawned: agy.spawned, home, copied };
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

describe("parseAntigravityUsageOutput", () => {
  it.effect("maps agy's quota buckets to usage windows", () =>
    Effect.gen(function* () {
      const windows = yield* parseAntigravityUsageOutput(`${USAGE_OUTPUT}\n`);
      expect(windows).toEqual([
        {
          id: "gemini-weekly",
          label: "Gemini · Weekly",
          kind: "weekly",
          usedPercent: 25,
          resetsAt: "2026-12-08T07:13:00.000Z",
          windowDurationMins: 7 * 24 * 60,
        },
        {
          id: "gemini-5h",
          label: "Gemini · 5-hour",
          kind: "session",
          usedPercent: 50,
          resetsAt: "2026-12-01T17:13:00.000Z",
          windowDurationMins: 5 * 60,
        },
        {
          id: "3p-5h",
          label: "Claude & GPT (shared) · 5-hour",
          kind: "session",
          usedPercent: 0,
          windowDurationMins: 5 * 60,
        },
      ]);
    }),
  );
});

describe("makeAntigravityUsageProbe", () => {
  it.effect("runs agy's /usage on a copy of the instance's sign-in, without a browser", () =>
    Effect.gen(function* () {
      const { limits, spawned, home, copied } = yield* runProbe({ stdout: text(USAGE_OUTPUT) });
      expect(copied).toBe('{"token":"t3"}');
      expect(limits.unavailable).toBeUndefined();
      expect(limits.windows.map((window) => window.id).toSorted()).toEqual([
        "3p-5h",
        "gemini-5h",
        "gemini-weekly",
      ]);
      expect(spawned).toHaveLength(1);
      const [command] = spawned;
      expect(command?.command).toBe("/opt/agy");
      expect(command?.args.slice(0, 4)).toEqual(["-p", "/usage", "--output-format", "json"]);
      expect(command?.options.env).toMatchObject({
        PATH: "/usr/bin",
        HOME: home,
        USERPROFILE: home,
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
        SSH_CONNECTION: expect.any(String),
      });
      expect(command?.options.env).not.toHaveProperty("GEMINI_API_KEY");
    }),
  );

  it.effect("stops at agy's sign-in prompt instead of waiting for a code", () =>
    Effect.gen(function* () {
      const { limits } = yield* runProbe({
        stdout: Stream.never,
        stderr: Stream.concat(text(AUTH_PROMPT), Stream.never),
      });
      expect(limits.unavailable).toMatchObject({
        reason: "unsupported",
        message: "Sign in with Google to see Antigravity limits.",
      });
    }),
  );

  it.effect("does not run agy before the instance has signed in", () =>
    Effect.gen(function* () {
      const { limits, spawned } = yield* runProbe({ stdout: text(USAGE_OUTPUT), signedIn: false });
      expect(spawned).toHaveLength(0);
      expect(limits.unavailable?.message).toBe("Sign in with Google to see Antigravity limits.");
    }),
  );

  it.effect("reports API key sign-ins as having no account limits", () =>
    Effect.gen(function* () {
      const { limits, spawned } = yield* runProbe({
        stdout: text(USAGE_OUTPUT),
        authMethod: "gemini-api-key",
      });
      expect(spawned).toHaveLength(0);
      expect(limits.unavailable?.reason).toBe("unsupported");
    }),
  );

  it.effect("reports unreadable output as a failed read", () =>
    Effect.gen(function* () {
      const { limits } = yield* runProbe({ stdout: text("not json") });
      expect(limits.unavailable).toMatchObject({ reason: "probeFailed" });
    }),
  );
});
