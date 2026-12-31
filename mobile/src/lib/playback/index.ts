import { Capacitor } from "@capacitor/core";
import { NativePlayback } from "./native";
import type { PlaybackPort } from "./port";
import { WebPlayback } from "./web";

export function isNativeAndroid(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";
}

export function createPlayback(): PlaybackPort {
  return isNativeAndroid() ? new NativePlayback() : new WebPlayback();
}
