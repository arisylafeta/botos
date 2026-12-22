/**
 * The Connect screen, in front of the whole app until it knows which BotOS server to talk to.
 *
 * At launch it connects straight to the server a person chose before (kept on this phone), else the one the build names
 * (EXPO_PUBLIC_BOTOS_URL, then EXPO_PUBLIC_OPENBOT_URL, then EXPO_PUBLIC_SERVER_URL). With neither, it asks for an
 * address: any self-hosted BotOS, like `https://bots.example.com` or `http://192.168.1.20:3200` on your own network.
 * An address typed here is checked (`/health` and the deployment description) before it is kept.
 */
import * as SecureStore from "expo-secure-store";
import {
  type ComponentType,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ActivityIndicator,
  Button,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  connectTo,
  currentServerUrl,
  disconnect,
  subscribeServer,
} from "./auth";
import { clientHeaders } from "./release";
import {
  configuredServerUrl,
  normalizeServerUrl,
  probeServer,
  type ServerUrlEnvironment,
  startingServerUrl,
} from "./server-url";
import { heading, input, muted } from "./ui";

/** Where the chosen server is kept on this phone. */
const KEY = "botos.server-url";

/** Plain http:// to any host in a development build; elsewhere only on the person's own network. */
const OPTIONS = { allowHttp: __DEV__ };

/** Expo inlines EXPO_PUBLIC_* only when each is written out in full, so they are read here one by one. */
const ENV: ServerUrlEnvironment = {
  EXPO_PUBLIC_BOTOS_URL: process.env.EXPO_PUBLIC_BOTOS_URL,
  EXPO_PUBLIC_OPENBOT_URL: process.env.EXPO_PUBLIC_OPENBOT_URL,
  EXPO_PUBLIC_SERVER_URL: process.env.EXPO_PUBLIC_SERVER_URL,
};

/** Forgets the chosen server and shows the Connect screen. The build's own server is offered there again. */
export async function chooseAnotherServer() {
  await SecureStore.deleteItemAsync(KEY);
  disconnect();
}

function ConnectScreen() {
  const [address, setAddress] = useState(configuredServerUrl(ENV) ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function connect() {
    setError("");
    const normalized = normalizeServerUrl(address, OPTIONS);
    if (!normalized.ok) {
      setError(normalized.reason);
      return;
    }
    setBusy(true);
    try {
      const answered = await probeServer(normalized.url, {
        headers: clientHeaders(),
      });
      if (!answered.ok) {
        setError(answered.reason);
        return;
      }
      await SecureStore.setItemAsync(KEY, answered.url);
      connectTo(answered.url);
    } finally {
      setBusy(false);
    }
  }
  return (
    <ScrollView contentContainerStyle={styles.body}>
      <Text accessibilityRole="header" style={heading}>
        Connect to Supabots
      </Text>
      <Text style={muted}>
        Enter the address of your Supabots server, like https://bots.example.com,
        or http://192.168.1.20:3200 on your own network.
      </Text>
      <TextInput
        accessibilityLabel="Server address"
        placeholder="https://bots.example.com"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        textContentType="URL"
        value={address}
        onChangeText={setAddress}
        onSubmitEditing={() => void connect()}
        editable={!busy}
        style={input}
      />
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      {busy ? (
        <ActivityIndicator accessibilityLabel="Connecting" />
      ) : (
        <Button
          title="Connect"
          disabled={!address.trim()}
          onPress={() => void connect()}
        />
      )}
    </ScrollView>
  );
}

/** The root layout behind the Connect screen. It is mounted afresh for each server, so nothing outlives a change. */
export function withServer(Layout: ComponentType) {
  return function ServerLayout() {
    const [starting, setStarting] = useState(true);
    const server = useSyncExternalStore(subscribeServer, currentServerUrl);
    useEffect(() => {
      let live = true;
      void SecureStore.getItemAsync(KEY)
        .catch(() => null)
        .then((saved) => {
          if (!live) return;
          const url = startingServerUrl(saved, ENV, OPTIONS);
          if (url) connectTo(url);
          setStarting(false);
        });
      return () => {
        live = false;
      };
    }, []);
    if (server) return <Layout key={server} />;
    if (starting)
      return (
        <View style={styles.starting}>
          <ActivityIndicator />
        </View>
      );
    return <ConnectScreen />;
  };
}

const styles = StyleSheet.create({
  body: { padding: 20, paddingTop: 80, gap: 16 },
  error: { color: "#b42318" },
  starting: { flex: 1, alignItems: "center", justifyContent: "center" },
});
