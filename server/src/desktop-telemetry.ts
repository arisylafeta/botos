/** Only the desktop shell's closed metadata may join the runtime's existing events. */
export function desktopTelemetryProperties(
  env: Record<string, string | undefined> = process.env,
): Record<string, string> {
  if (env.SUPABOTS_DISTRIBUTION !== "desktop") return {};

  const properties: Record<string, string> = {
    openbot_distribution: "desktop",
  };
  for (const [input, output, allowed] of [
    [
      "SUPABOTS_PLATFORM",
      "openbot_platform",
      ["macos", "windows", "linux", "other"],
    ],
    ["SUPABOTS_ARCH", "openbot_arch", ["aarch64", "x86_64", "other"]],
    ["SUPABOTS_ENGINE", "openbot_engine", ["docker", "podman", "none"]],
  ] as const) {
    const value = env[input];
    if (value && allowed.some((item) => item === value))
      properties[output] = value;
  }
  for (const [input, output, pattern] of [
    // The app's own version keeps a release candidate's label, as `1.0.0-rc.5`: a closed word and
    // at most one number, never free text.
    ["SUPABOTS_VERSION", "openbot_version", APP_VERSION],
    ["SUPABOTS_OS_VERSION", "openbot_os_version", NUMERIC_VERSION],
  ] as const) {
    const value = env[input];
    if (
      value &&
      value.length <= 32 &&
      value.trim() === value &&
      pattern.test(value)
    ) {
      properties[output] = value;
    }
  }
  return properties;
}

const NUMERIC_VERSION = /^\d+(?:\.\d+){1,3}$/;
const APP_VERSION =
  /^\d+(?:\.\d+){1,3}(?:-(?:alpha|beta|rc|dev|pre|preview|canary)(?:\.\d{1,9})?)?$/;
