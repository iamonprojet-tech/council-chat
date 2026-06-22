import { strict as assert } from "node:assert";
import { test } from "node:test";

import { fetchPublicMediaResponse } from "./storage.ts";

test("fetchPublicMediaResponse: valide chaque Location de redirect", async () => {
  const seen: RequestInit[] = [];
  const fetchImpl: typeof fetch = async (_url, init) => {
    seen.push(init ?? {});
    return new Response(null, {
      status: 302,
      headers: { location: "http://169.254.169.254/latest/meta-data/" },
    });
  };

  await assert.rejects(
    () => fetchPublicMediaResponse("https://8.8.8.8/media", fetchImpl),
    /IP interne/,
  );
  assert.equal(seen[0]?.redirect, "manual");
});

test("fetchPublicMediaResponse: suit un redirect public après validation", async () => {
  const urls: string[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    assert.equal(init?.redirect, "manual");
    urls.push(String(url));
    if (urls.length === 1) {
      return new Response(null, {
        status: 302,
        headers: { location: "https://8.8.4.4/final" },
      });
    }
    return new Response("ok", { status: 200 });
  };

  const { response, finalUrl } = await fetchPublicMediaResponse("https://8.8.8.8/media", fetchImpl);
  assert.equal(response.status, 200);
  assert.equal(finalUrl, "https://8.8.4.4/final");
  assert.deepEqual(urls, ["https://8.8.8.8/media", "https://8.8.4.4/final"]);
});
