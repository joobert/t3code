import type {
  AntigravitySettings,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";

import type { AntigravityInstallationError } from "./AntigravityInstallation.ts";

const WINDOW_MINS = new Map([
  ["5h", 5 * 60],
  ["weekly", 7 * 24 * 60],
]);
const AUTH_PROMPT = "Authentication required";
const TOKEN_FILE = "antigravity-oauth-token";
// Credentials that would make agy report an API key's quota instead of the Google account's.
const CREDENTIAL_ENVIRONMENT_KEYS = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GEMINI_HOME",
]);

const Bucket = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.optional(Schema.String),
  window: Schema.optional(Schema.String),
  remaining_fraction: Schema.optional(Schema.Number),
  reset_time: Schema.optional(Schema.String),
});
const UsageOutput = Schema.Struct({
  command: Schema.Struct({
    name: Schema.Literal("usage"),
    data: Schema.Struct({
      groups: Schema.Array(
        Schema.Struct({
          name: Schema.optional(Schema.String),
          buckets: Schema.optional(Schema.Array(Bucket)),
        }),
      ),
    }),
  }),
});
const decodeUsageOutput = Schema.decodeEffect(Schema.fromJsonString(UsageOutput));

class AntigravityUsageExitError extends Schema.TaggedError<AntigravityUsageExitError>()(
  "AntigravityUsageExitError",
  { exitCode: Schema.Number },
) {}

function resetsAt(value: string | undefined): string | undefined {
  const parsed = value ? DateTime.make(value) : Option.none();
  // An untouched rolling window reports its reset as the Unix epoch.
  return Option.isSome(parsed) && DateTime.toEpochMillis(parsed.value) > 0
    ? DateTime.formatIso(parsed.value)
    : undefined;
}

/** Windows from the JSON that `agy -p /usage --output-format json` prints. */
function antigravityUsageWindows(output: typeof UsageOutput.Type): ServerProviderUsageWindow[] {
  const windows = new Map<string, ServerProviderUsageWindow>();
  for (const group of output.command.data.groups) {
    for (const bucket of group.buckets ?? []) {
      const remaining = bucket.remaining_fraction;
      if (remaining === undefined || !Number.isFinite(remaining)) continue;
      // Argon and Carbon are metered separately from the default Gemini buckets.
      const family = bucket.id.startsWith("gemini-argon-")
        ? group.name?.trim() || "Gemini Argon"
        : bucket.id.startsWith("gemini-carbon-")
          ? group.name?.trim() || "Gemini Carbon"
          : bucket.id.startsWith("gemini-")
            ? "Gemini"
            : bucket.id.startsWith("3p-")
              ? "Claude & GPT (shared)"
              : group.name?.trim() || bucket.id;
      const weekly = bucket.window === "weekly";
      const session = bucket.window === "5h";
      const windowDurationMins = WINDOW_MINS.get(bucket.window ?? "");
      const reset = resetsAt(bucket.reset_time);
      windows.set(bucket.id, {
        id: bucket.id,
        label: `${family} · ${weekly ? "Weekly" : session ? "5-hour" : bucket.name?.trim() || "Quota"}`,
        kind: weekly ? "weekly" : session ? "session" : "other",
        usedPercent: (1 - Math.max(0, Math.min(1, remaining))) * 100,
        ...(reset ? { resetsAt: reset } : {}),
        ...(windowDurationMins === undefined ? {} : { windowDurationMins }),
      });
    }
  }
  return [...windows.values()];
}

export const parseAntigravityUsageOutput = (stdout: string) =>
  decodeUsageOutput(stdout.trim()).pipe(Effect.map(antigravityUsageWindows));

/**
 * Reads limits through agy's own `/usage` command, the headless CLI use Antigravity's terms allow,
 * instead of calling Google's internal quota APIs with agy's credentials.
 */
export const makeAntigravityUsageProbe = Effect.fn("makeAntigravityUsageProbe")(function* (input: {
  readonly profileDirectory: string;
  readonly authMethod: AntigravitySettings["authMethod"];
  readonly executablePath: Effect.Effect<string, AntigravityInstallationError>;
  readonly environment: NodeJS.ProcessEnv;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  // Headless agy has no --gemini-dir; it keeps its sign-in under <home>/.gemini/antigravity-cli.
  const home = path.join(input.profileDirectory, "usage-cli");
  const cliDataDirectory = path.join(home, ".gemini", "antigravity-cli");
  const logFile = path.join(home, "usage.log");
  const signIn = path.join(input.profileDirectory, "antigravity-acp", TOKEN_FILE);
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.environment)) {
    if (value !== undefined && !CREDENTIAL_ENVIRONMENT_KEYS.has(key.toUpperCase())) {
      environment[key] = value;
    }
  }
  Object.assign(environment, {
    HOME: home,
    USERPROFILE: home,
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    // Over "SSH", agy prints a sign-in link instead of opening a browser when signed out.
    SSH_CONNECTION: input.environment.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0",
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
  });

  const runUsage = Effect.fn("AntigravityUsage.runUsage")(function* (executablePath: string) {
    const child = yield* spawner.spawn(
      ChildProcess.make(
        executablePath,
        ["-p", "/usage", "--output-format", "json", "--log-file", logFile],
        { cwd: home, env: environment, extendEnv: false, shell: false, stdin: "ignore" },
      ),
    );
    const output = Effect.gen(function* () {
      const stdout = yield* child.stdout.pipe(Stream.decodeText(), Stream.mkString);
      const exitCode = yield* child.exitCode;
      if (Number(exitCode) !== 0) {
        return yield* new AntigravityUsageExitError({ exitCode: Number(exitCode) });
      }
      return stdout;
    });
    // Signed out, agy prints a sign-in prompt on stderr and waits for a pasted code.
    const signInPrompt = child.stderr.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.filter((line) => line.startsWith(AUTH_PROMPT)),
      Stream.runHead,
      Effect.flatMap((prompt) => (Option.isSome(prompt) ? Effect.undefined : Effect.never)),
    );
    return yield* Effect.raceFirst(output, signInPrompt);
  });

  const read = Effect.gen(function* () {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    if (input.authMethod !== "oauth-personal" && input.authMethod !== "oauth-business") {
      return makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });
    }
    const signedOut = makeUnavailableUsageLimits({
      checkedAt,
      reason: "unsupported",
      message: "Sign in with Google to see Antigravity limits.",
    });
    if (!(yield* fs.exists(signIn))) return signedOut;
    yield* fs.makeDirectory(cliDataDirectory, { recursive: true });
    yield* fs.copyFile(signIn, path.join(cliDataDirectory, TOKEN_FILE));
    yield* fs.remove(logFile, { force: true });
    const stdout = yield* Effect.scoped(runUsage(yield* input.executablePath));
    if (stdout === undefined) return signedOut;
    const windows = yield* parseAntigravityUsageOutput(stdout);
    if (windows.length === 0) {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "probeFailed",
        message: "Antigravity did not return usable quota information.",
      });
    }
    return makeUsageLimits({ checkedAt, windows });
  });

  const probe: Effect.Effect<ServerProviderUsageLimits> = read.pipe(
    Effect.timeout("30 seconds"),
    Effect.catch(() =>
      Effect.gen(function* () {
        return makeUnavailableUsageLimits({
          checkedAt: DateTime.formatIso(yield* DateTime.now),
          reason: "probeFailed",
          message: "Could not read Antigravity limits. Refresh provider status to retry.",
        });
      }),
    ),
  );
  return { probe };
});
