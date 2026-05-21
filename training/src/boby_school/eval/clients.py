from __future__ import annotations

import asyncio
import time
from abc import ABC, abstractmethod
from collections.abc import Callable

import httpx
from pydantic import BaseModel


class CompletionResponse(BaseModel):
    text: str
    prompt_tokens: int
    completion_tokens: int
    latency_ms: float
    finish_reason: str = "stop"
    confidence: float | None = None


class LLMClient(ABC):
    @abstractmethod
    async def complete(
        self,
        prompt: str,
        max_tokens: int = 1024,
        temperature: float = 0.2,
        stop: list[str] | None = None,
    ) -> CompletionResponse: ...


class MockLLMClient(LLMClient):
    """Client mock pour tests unitaires et baselines déterministes.

    Le scripted_responder reçoit le prompt et retourne (text, confidence).
    Par défaut, retourne une chaîne fixe et confidence 0.5.
    """

    def __init__(
        self,
        scripted_responder: Callable[[str], tuple[str, float]] | None = None,
        latency_ms: float = 1.0,
    ) -> None:
        self._responder = scripted_responder or (lambda _prompt: ("// mock output", 0.5))
        self._latency_ms = latency_ms

    async def complete(
        self,
        prompt: str,
        max_tokens: int = 1024,
        temperature: float = 0.2,
        stop: list[str] | None = None,
    ) -> CompletionResponse:
        await asyncio.sleep(self._latency_ms / 1000.0)
        text, confidence = self._responder(prompt)
        return CompletionResponse(
            text=text,
            prompt_tokens=len(prompt.split()),
            completion_tokens=len(text.split()),
            latency_ms=self._latency_ms,
            confidence=confidence,
        )


class VLLMClient(LLMClient):
    """Client HTTP vers un endpoint vLLM OpenAI-compatible.

    Branché sur le pod RunPod via l'IP Tailscale en S1.5. Pour S1, ne pas instancier
    sans pod actif — laisse le TODO de configuration dans le runner CLI.
    """

    def __init__(
        self,
        base_url: str,
        model: str = "qwen3-27b",
        api_key: str | None = None,
        timeout: float = 120.0,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        self._model = model
        self._headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        self._timeout = timeout

    async def complete(
        self,
        prompt: str,
        max_tokens: int = 1024,
        temperature: float = 0.2,
        stop: list[str] | None = None,
    ) -> CompletionResponse:
        payload = {
            "model": self._model,
            "prompt": prompt,
            "max_tokens": max_tokens,
            "temperature": temperature,
            "logprobs": 1,
        }
        if stop:
            payload["stop"] = stop

        start = time.perf_counter()
        async with httpx.AsyncClient(timeout=self._timeout) as http:
            resp = await http.post(
                f"{self._base_url}/v1/completions", json=payload, headers=self._headers
            )
            resp.raise_for_status()
            data = resp.json()
        latency_ms = (time.perf_counter() - start) * 1000.0

        choice = data["choices"][0]
        usage = data.get("usage", {})
        confidence = _mean_logprob_to_confidence(choice.get("logprobs"))

        return CompletionResponse(
            text=choice["text"],
            prompt_tokens=usage.get("prompt_tokens", 0),
            completion_tokens=usage.get("completion_tokens", 0),
            latency_ms=latency_ms,
            finish_reason=choice.get("finish_reason", "stop"),
            confidence=confidence,
        )


def _mean_logprob_to_confidence(
    logprobs_obj: dict[str, list[float | None]] | None,
) -> float | None:
    """vLLM renvoie token_logprobs : list[float|None]. Convertit en proba moyenne ∈ [0,1]."""
    if not logprobs_obj:
        return None
    token_logprobs: list[float | None] = logprobs_obj.get("token_logprobs") or []
    valid = [lp for lp in token_logprobs if lp is not None]
    if not valid:
        return None
    import math

    mean_lp = sum(valid) / len(valid)
    return math.exp(mean_lp)
