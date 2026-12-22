# Supabots AI Provider Onboarding

Supabots uses a single capability-aware provider registry (`shared/provider-registry.ts`) across all three AI modalities — **Chat / Brain**, **Voice**, and **Image**. Connect a provider key once (via environment variables or the encrypted Vault), and every modality that provider supports becomes available while still letting you mix and match defaults per modality.

---

## Supported Providers & Capabilities

| Provider ID | Display Name | Capabilities | Default Models | Env Vars | Vault `keyId` (`kind = "model"`) |
| --- | --- | --- | --- | --- | --- |
| `anthropic` | Anthropic | Chat | Chat: `claude-sonnet-5-5` | `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL` | `anthropic-api-key` |
| `openai` | OpenAI | Chat, Voice, Image | Chat: `gpt-5.5`<br>Voice: `gpt-live-1.2`<br>Image: `gpt-image-1` | `OPENAI_API_KEY`, `OPENAI_BASE_URL` | `openai-api-key` |
| `google` | Google Gemini | Chat, Voice, Image | Chat: `gemini-2.5-flash`<br>Voice: `gemini-2.5-flash-native-audio`<br>Image: `gemini-2.5-flash-image` | `GEMINI_API_KEY` or `GOOGLE_API_KEY`, `GOOGLE_GENERATIVE_AI_BASE_URL` | `google-api-key` |
| `xai` | xAI | Voice, Image | Voice: `grok-realtime`<br>Image: `grok-imagine-image-2.0` | `XAI_API_KEY` | `xai-api-key` |
| `fal` | Fal.ai | Image | Generate: `fal-ai/flux-pro/v1.1`<br>Edit: `fal-ai/flux-kontext/pro` | `FAL_KEY` or `FAL_API_KEY` | `fal-api-key` |
| `custom` | Custom OpenAI-Compatible | Image | `gpt-image-1` (overridable via `SUPABOTS_IMAGE_MODEL`) | `SUPABOTS_IMAGE_BASE_URL`, `SUPABOTS_IMAGE_API_KEY` (optional), `SUPABOTS_IMAGE_MODEL` | `custom-image-api-key` |

---

## 1. Chat / Brain Modality

Configure the primary reasoning model used by built-in Bots:

```bash
# Choose provider ("openai" or "anthropic") and optional model override
SUPABOTS_PROVIDER=anthropic
SUPABOTS_MODEL=claude-sonnet-5-5
ANTHROPIC_API_KEY=sk-ant-...

# Or OpenAI (including compatible gateways via OPENAI_BASE_URL)
SUPABOTS_PROVIDER=openai
SUPABOTS_MODEL=gpt-5.5
OPENAI_API_KEY=sk-...
# Optional custom gateway (OpenRouter, LiteLLM, Ollama, vLLM):
# OPENAI_BASE_URL=https://openrouter.ai/api/v1
```

**Vault resolution:** Live `model` credentials stored in the encrypted Vault (e.g. `provider = "openai"`, `keyId = "openai-api-key"`) take precedence over environment variables and rotate immediately without restarting the server.

---

## 2. Voice Modality

Real-time bidirectional voice is opted in explicitly so chat credentials never silently activate voice calls:

```bash
# OpenAI Live / Realtime
SUPABOTS_VOICE_PROVIDER=openai-live        # or "openai-realtime" | "xai-realtime"
SUPABOTS_VOICE_MODEL=gpt-live-1.2          # default for openai-live
SUPABOTS_VOICE_API_KEY=sk-...
SUPABOTS_VOICE_NAME=marin                  # default: "marin" (OpenAI) or "ara" (xAI)

# Or xAI Grok Realtime
SUPABOTS_VOICE_PROVIDER=xai-realtime
SUPABOTS_VOICE_MODEL=grok-realtime
SUPABOTS_VOICE_API_KEY=xai-...
SUPABOTS_VOICE_NAME=ara
```

Legacy aliases (`VOICE_PROVIDER`, `VOICE_MODEL`, `VOICE_API_KEY`, `VOICE_NAME`) are also supported.

---

## 3. Image Modality (`generate_image`)

When any image-capable provider is configured (in the encrypted Vault or environment), Bots automatically gain the built-in `generate_image` tool for both text-to-image generation and multi-reference image editing (up to 5 reference attachments per call, capped at 4 images per turn). When no image provider is configured, `generate_image` is omitted from tool lists cleanly.

### Auto-Detection Order

If `SUPABOTS_IMAGE_PROVIDER` is unset, Supabots resolves the first configured image provider in this priority order:

1. `google` (`GEMINI_API_KEY` / `GOOGLE_API_KEY` or Vault `google-api-key`)
2. `xai` (`XAI_API_KEY` or Vault `xai-api-key`)
3. `openai` (`OPENAI_API_KEY` or Vault `openai-api-key`)
4. `fal` (`FAL_KEY` / `FAL_API_KEY` or Vault `fal-api-key`)
5. `custom` (`SUPABOTS_IMAGE_BASE_URL` + optional `SUPABOTS_IMAGE_API_KEY` or Vault `custom-image-api-key`)

### Provider Configuration Examples

```bash
# Google Gemini / Nano Banana (default model: gemini-2.5-flash-image)
SUPABOTS_IMAGE_PROVIDER=google
GEMINI_API_KEY=AIza...
# Optional model override:
# SUPABOTS_IMAGE_MODEL=gemini-3.1-flash-image

# xAI Grok Imagine (default model: grok-imagine-image-2.0)
SUPABOTS_IMAGE_PROVIDER=xai
XAI_API_KEY=xai-...

# OpenAI (default model: gpt-image-1)
SUPABOTS_IMAGE_PROVIDER=openai
OPENAI_API_KEY=sk-...

# Fal.ai (default generate: fal-ai/flux-pro/v1.1, edit: fal-ai/flux-kontext/pro)
SUPABOTS_IMAGE_PROVIDER=fal
FAL_KEY=...

# Custom OpenAI-Compatible Endpoint (OpenRouter, Together, Fireworks, LiteLLM, local Flux/ComfyUI)
SUPABOTS_IMAGE_PROVIDER=custom
SUPABOTS_IMAGE_BASE_URL=http://localhost:8188/v1
SUPABOTS_IMAGE_MODEL=flux-1-dev
# Optional bearer key (omit for keyless local proxies):
# SUPABOTS_IMAGE_API_KEY=...
```

### Security Invariants

- **Header-only keys:** Google Gemini keys are sent exclusively via `x-goog-api-key` (never `?key=` query strings).
- **Zero-SSRF responses:** OpenAI, xAI, and Custom endpoints strictly request `b64_json` and reject URL-only responses. Fal.ai uses `sync_mode: true` inline data URIs and rejects any non-`data:` URL outside `https://*.fal.media/` or `https://*.fal.ai/`.
- **Blocked metadata hosts:** Custom endpoint URLs are checked against `isNeverAllowedHostname` to block cloud instance metadata endpoints.
- **Scoped attachments:** Reference images are loaded strictly from the current conversation's attachments (`loadAttachmentForTurn`), and generated images are MIME-sniffed (`image/png`, `image/jpeg`, `image/webp`) and saved directly to the conversation's live channel.

---

## Adding a New Provider Adapter

To add a new image provider to Supabots:

1. **Register metadata in `shared/provider-registry.ts`:**
   - Add the provider ID to `CAPABILITY_PROVIDER_IDS` (and `IMAGE_PROVIDER_IDS` if it supports image generation).
   - Add its entry to `PROVIDER_REGISTRY` with `displayName`, `capabilities`, `defaultModels`, `envVars`, and `vaultKeyId`.
2. **Implement `ImageProviderAdapter` in `server/src/media/image-provider.ts`:**
   - Create a factory returning `{ id, model, generate(request) }` using native `fetch` with `AbortSignal.timeout(90_000)` + caller `signal`.
   - Send credentials only via request headers and return raw `Uint8Array` bytes (preferring inline base64 / data URIs and rejecting unvalidated external URLs).
   - Register the factory in `IMAGE_PROVIDER_REGISTRY`.
3. **Add unit tests in `server/tests/media/image-provider.test.ts`:**
   - Cover text-to-image generation, reference editing, header-only auth, invalid/URL-only response rejection, and timeout/error handling.
