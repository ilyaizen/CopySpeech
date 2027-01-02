#!/usr/bin/env node
// Run the Android Gradle wrapper with the host JDK when JAVA_HOME is not set.
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MOBILE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const ANDROID_DIR = join(MOBILE_DIR, "android");
const args = process.argv.slice(2);

const fallbackJdk = join(homedir(), ".local", "opt", "jdk-21");
const env = { ...process.env };
if (!env.JAVA_HOME && existsSync(fallbackJdk)) {
  env.JAVA_HOME = fallbackJdk;
  env.PATH = `${join(fallbackJdk, "bin")}:${env.PATH ?? ""}`;
}
if (
  !env.ANDROID_HOME &&
  !env.ANDROID_SDK_ROOT &&
  existsSync(join(homedir(), ".local", "share", "android-sdk"))
) {
  env.ANDROID_HOME = join(homedir(), ".local", "share", "android-sdk");
  env.ANDROID_SDK_ROOT = env.ANDROID_HOME;
}

if (args.some((arg) => arg === "assembleDebug" || arg.endsWith(":assembleDebug"))) {
  const apk = join(ANDROID_DIR, "app", "build", "outputs", "apk", "debug", "app-debug.apk");
  if (existsSync(apk)) rmSync(apk, { force: true });
}

const wrapper = process.platform === "win32" ? "gradlew.bat" : "./gradlew";
const result = spawnSync(wrapper, args, { cwd: ANDROID_DIR, stdio: "inherit", env });
process.exit(result.status ?? 1);
