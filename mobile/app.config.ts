import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExpoConfig } from "expo/config";

const projectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID;
/** The OpenBot release this app is built from: the repository's own version, which the app names on every request. */
const openbotRelease = (
  JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8")) as {
    version: string;
  }
).version;
// The name people see is BotOS. The slug, scheme and bundle identifiers stay as they are, so EAS projects, sign-in
// callbacks (openbotmobile://) and installed apps keep working.
const config: ExpoConfig = {
  name: "BotOS",
  slug: "openbot",
  version: "0.0.1",
  scheme: "openbotmobile",
  ios: {
    bundleIdentifier: "ai.openbot.mobile",
    supportsTablet: true,
    // A self-hosted BotOS on your own network (http://192.168.x.x:3200) is reachable without HTTPS; the internet is not.
    infoPlist: { NSAppTransportSecurity: { NSAllowsLocalNetworking: true } },
  },
  android: { package: "ai.openbot.mobile" },
  plugins: [
    "expo-router",
    "expo-secure-store",
    ["expo-notifications", { defaultChannel: "openbot" }],
  ],
  extra: { openbotRelease, ...(projectId ? { eas: { projectId } } : {}) },
};
export default config;
