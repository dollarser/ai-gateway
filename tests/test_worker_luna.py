"""Cloud model routing, authentication and protocol isolation."""

import json
import unittest
from dataclasses import replace
import httpx
from gateway_http_fixture import GatewayHTTPFixture
from gateway.usage import UsageTracker
from gateway.worker_openai import LUNA_MODEL_ENTRY


class LunaGatewayTests(GatewayHTTPFixture, unittest.TestCase):
    def configure(self, backend):
        self.app.state.settings = replace(
            self.app.state.settings,
            accounts_worker_url="https://accounts.hilex.me",
            accounts_worker_secret="internal-secret-test-" * 3,
        )
        self.client.portal.call(self.mock.aclose)
        self.mock = httpx.AsyncClient(transport=httpx.MockTransport(backend))
        self.app.state.client = self.mock

    def test_chat_and_responses_use_worker_lease_without_sglang_rewrites(self):
        seen = []

        async def backend(request):
            seen.append(request.url.path)
            self.assertEqual(request.url.host, "accounts.hilex.me")
            self.assertEqual(
                request.headers["authorization"],
                "Bearer " + self.app.state.settings.accounts_worker_secret,
            )
            self.assertTrue(request.headers["x-gateway-lease"])
            self.assertNotIn("x-client-id", request.headers)
            body = json.loads(request.content)
            self.assertEqual(body["model"], "gpt-6-luna")
            if "messages" in body:
                self.assertEqual(body["messages"][0]["role"], "developer")
                self.assertEqual(body["reasoning_effort"], "none")
                return httpx.Response(
                    200,
                    json={
                        "id": "chat-id",
                        "usage": {"prompt_tokens": 10, "completion_tokens": 2},
                        "choices": [],
                    },
                )
            return httpx.Response(
                200,
                json={
                    "id": "resp-id",
                    "usage": {"input_tokens": 11, "output_tokens": 3},
                    "output": [],
                },
            )

        self.configure(backend)
        headers = {"Authorization": "Bearer " + self.key(["qwen"])["key"]}
        for path, fields in [
            (
                "/v1/chat/completions",
                {
                    "messages": [{"role": "developer", "content": "hello"}],
                    "reasoning_effort": "none",
                },
            ),
            ("/v1/responses", {"input": "hello"}),
        ]:
            r = self.client.post(
                "https://api.hilex.me" + path,
                headers=headers,
                json={"model": "gpt-6-luna", **fields},
            )
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.headers["cache-control"], "no-store")
        self.assertEqual(
            seen, ["/internal/openai/chat-completions", "/internal/openai/responses"]
        )
        rows = self.requests.values()
        self.assertEqual(
            sorted((r["prompt_tokens"], r["completion_tokens"]) for r in rows),
            [(10, 2), (11, 3)],
        )

    def test_catalog_retains_luna_when_local_models_are_down_and_filters_modalities(
        self,
    ):
        async def backend(request):
            if request.url.path == "/internal/openai-models":
                return httpx.Response(200, json={"data": [LUNA_MODEL_ENTRY]})
            raise httpx.ConnectError("backend down")

        self.configure(backend)
        headers = {"Authorization": "Bearer " + self.key(["qwen"])["key"]}
        r = self.client.get("https://api.hilex.me/v1/models", headers=headers)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["data"], [LUNA_MODEL_ENTRY])
        r = self.client.get(
            "https://api.hilex.me/v1/models?output_modalities=embeddings",
            headers=headers,
        )
        self.assertEqual(r.json()["data"], [])

    def test_auth_required_and_local_bypass_cannot_use_cloud_budget(self):
        payload = {
            "model": "gpt-6-luna",
            "messages": [{"role": "user", "content": "hi"}],
        }
        self.assertEqual(
            self.client.post(
                "https://api.hilex.me/v1/chat/completions", json=payload
            ).status_code,
            401,
        )
        key = self.key(["asr"])["key"]
        self.assertEqual(
            self.client.post(
                "https://api.hilex.me/v1/chat/completions",
                json=payload,
                headers={"Authorization": "Bearer " + key},
            ).status_code,
            403,
        )
        import asyncio

        async def local():
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=self.app, client=("127.0.0.1", 12345))
            ) as c:
                return await c.post(
                    "http://127.0.0.1:18901/v1/chat/completions", json=payload
                )

        self.assertEqual(asyncio.run(local()).status_code, 403)

    def test_local_qwen_responses_keeps_native_shape_and_disallows_shared_state(self):
        seen = []

        async def backend(request):
            if request.url.path == "/v1/models":
                return httpx.Response(200, json={"data": []})
            self.assertEqual(str(request.url), "http://127.0.0.1:30007/v1/responses")
            self.assertNotIn("authorization", request.headers)
            payload = json.loads(request.content)
            seen.append(payload)
            assert not payload["store"]
            assert "messages" not in payload and "stream_options" not in payload
            return httpx.Response(
                200,
                text='data: {"type":"response.completed","response":{"id":"resp-qwen","usage":{"input_tokens":13,"output_tokens":4}}}\n\n',
                headers={"Content-Type": "text/event-stream"},
            )

        self.configure(backend)
        payload = {
            "model": "Qwen3.8-27B",
            "input": "hello",
            "stream": True,
            "max_output_tokens": 32,
        }
        headers = {"Authorization": "Bearer " + self.key(["qwen"])["key"]}
        url = "https://api.hilex.me/v1/responses"
        for forbidden in (
            {"background": True},
            {"store": True},
            {"previous_response_id": "resp-other"},
        ):
            self.assertEqual(
                self.client.post(
                    url, headers=headers, json={**payload, **forbidden}
                ).status_code,
                422,
            )
        self.assertEqual(seen, [])
        response = self.client.post(url, headers=headers, json=payload)
        self.assertEqual(response.status_code, 200)
        self.assertIn("response.completed", response.text)
        self.assertEqual(seen, [{**payload, "store": False}])
        row = list(self.requests.values())[-1]
        self.assertEqual((row["prompt_tokens"], row["completion_tokens"]), (13, 4))

    def test_responses_sse_usage_is_recorded_exactly(self):
        tracker = UsageTracker(streaming=True)
        value = json.dumps(
            {
                "type": "response.completed",
                "response": {
                    "id": "resp-sse",
                    "usage": {"input_tokens": 12, "output_tokens": 7},
                },
            }
        ).encode()
        for block in [b"data: " + value[:20], value[20:] + b"\n\n"]:
            tracker.feed(block)
        self.assertEqual(tracker.result(), (12, 7, True))
        self.assertEqual(tracker.response_id, "resp-sse")
