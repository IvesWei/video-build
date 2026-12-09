# Video Model Integration

## Configuration

Video generation has its own server-side credentials, separate from the script model. Add the following to the local `.env` and restart the API. Never put keys in frontend code or commit them.

```dotenv
VIDEO_PROVIDER=openai
VIDEO_BASE_URL=https://api.openai.com/v1
VIDEO_MODEL=sora-2
VIDEO_API_KEY=
VIDEO_DURATIONS=4,8,12
VIDEO_POLL_INTERVAL_MS=5000
VIDEO_JOB_TIMEOUT_MS=1800000
VIDEO_OUTPUT_HOSTS=
```

The example is a protocol preset, not confirmation of service availability. A purchased provider must implement one of the contracts below. OpenAI-compatible chat completions alone do not imply video compatibility. Other vendor protocols require a dedicated adapter in `server/videos.js`, or a gateway that translates to the JSON async contract. Obtain the vendor's video API documentation before selecting the adapter.

`VIDEO_DURATIONS` lists supported integer seconds (1-60); set it to the provider/model's actual supported values. OpenAI mode supports 9:16 and 16:9, requesting 720x1280 or 1280x720. JSON async mode also supports 1:1; the gateway must support the advertised ratios. The UI checks configuration presence only, not account balance, model permissions, remote availability, or pricing.

## OpenAI Videos Contract

Requests use `Authorization: Bearer VIDEO_API_KEY` and the configured base URL prefix.

- `POST /videos`: multipart fields `model`, `prompt`, `seconds` (string), `size`. Exclusions are appended to the prompt; there is no invented negative-prompt API parameter.
- Response: `{ "id": "provider-task", "status": "queued" }`.
- `GET /videos/:id`: `{ "id": "provider-task", "status": "in_progress", "progress": 30 }` or `completed` / `failed`.
- `GET /videos/:id/content`: MP4 bytes when completed. This request receives bearer authorization only at the configured API base.

No image references, model-specific audio controls, webhooks, or vendor cancellation API are implemented.

## JSON Async Contract

Use `VIDEO_PROVIDER=json-async` and the gateway's HTTPS base URL. This is an explicit integration contract, not a universal vendor standard.

```http
POST /videos
Authorization: Bearer <server-side key>
Content-Type: application/json
```

```json
{
  "model": "your-model",
  "prompt": "A self-contained shot description",
  "negative_prompt": "No logos",
  "duration": 8,
  "aspect_ratio": "9:16"
}
```

Creation returns `{ "id": "provider-task", "status": "queued" }`. Query `GET /videos/:id` with bearer authorization; a successful result is:

```json
{
  "id": "provider-task",
  "status": "succeeded",
  "progress": 100,
  "video_url": "https://cdn.your-provider.example/result.mp4"
}
```

Accepted pending states are `queued`, `pending`, `running`, `processing`, and `in_progress`; final states are `completed`, `succeeded`, `failed`, and `cancelled`. The result URL must be HTTPS on the configured base host or an exact host in `VIDEO_OUTPUT_HOSTS`. Signed query strings are supported; redirects, URL credentials, and private IP literals are rejected. Output URLs must be directly downloadable without bearer authorization; provider keys are never sent to CDN hosts. Do not allow untrusted arbitrary output hosts. Local HTTP mocks require both `VIDEO_ALLOW_HTTP=true` and `NODE_ENV=development` or `test`.

## Workflow And Safety

In the draft, each shot has a text-to-video panel. Review the prompt, exclusions, duration and ratio, check the possible-cost confirmation, then generate. The source photo is not sent as an image reference. Results are previewed and downloaded before explicit adoption; adoption assigns the local video ID and updates the shot duration to the selected generated duration. Existing photos are preserved and can be selected again. Replacing all shots with a new script does not delete original files.

Each submission has a browser-persisted UUID. Repeating the same UUID and input returns the same local job without another provider POST. A changed input with the same UUID is rejected. A lost HTTP response can be reconciled through this same-ID action. There is no automatic paid POST retry and no promise of provider-side exactly-once behavior: if the provider accepts a request but its task ID cannot be saved, the job is marked uncertain. Check the provider console before starting another request. Request cancellation/refunds must be handled at the provider.

At most two tasks run concurrently. Network/status-query errors use capped backoff against the same provider task until the configured deadline (30 minutes by default). Known task IDs resume polling after restart; orphaned submissions without a provider ID fail safely, and changed provider configuration prevents resuming against a different endpoint. Jobs and MP4s persist under `MEDIA_STORE_PATH/video-jobs` and `MEDIA_STORE_PATH/videos`; temporary downloads use `video-temp`, separate from render temp files.

Provider JSON is limited to 1 MiB; videos to 100 MiB. Downloads are fully decoded and normalized with FFmpeg before becoming completed local assets. Normalization removes audio and trims to requested duration. Final rendering accepts mixed photo/video shots, repeats short video clips to fill shot duration, scales/pads to the project ratio, and produces silent H.264 MP4. Narration, subtitles and timeline audio remain unimplemented.

This is a single-process, local prototype with no authentication, billing estimate, automatic deletion or shared-store process lock. Do not expose it to the public internet or run multiple API processes against one media store. Generated content and continuity still need human review.

## Verification

Run `npm run build` and `npm run test:server`. Tests use mock OpenAI/JSON async providers, including failure recovery, idempotency, restart recovery, safe downloads, real MP4 decoding, range serving and mixed photo/video rendering. No purchased provider has been live-tested; configure the purchased service and test one short clip before broader use.