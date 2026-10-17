import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { sendWithFiles, uploadConversationFile, type UploadResult } from "./send_with_files.ts";

describe("send_with_files", () => {
  it("un envoi refusé après le dépôt ne devient pas un succès", async () => {
    const result = await sendWithFiles({ files: ["f"], ensureConversation: async () => "c", upload: async () => ({ ok: true, id: "f" }), send: async () => false });
    assert.equal(result.sent, false);
  });
  it("crée la discussion, dépose chaque fichier puis envoie si tout a réussi", async () => {
    const calls: string[] = [];
    const out = await sendWithFiles({
      files: ["a", "b"],
      uploadedIds: ["deja"],
      ensureConversation: async () => { calls.push("create"); return "c1"; },
      upload: async (conv, f) => { calls.push(`up:${conv}:${f}`); return { ok: true, id: `id-${f}` }; },
      send: async (conv, ids) => { calls.push(`send:${conv}:${ids.join(",")}`); },
    });
    assert.deepEqual(calls, ["create", "up:c1:a", "up:c1:b", "send:c1:deja,id-a,id-b"]);
    assert.deepEqual(out, { conversationId: "c1", results: [{ ok: true, id: "id-a" }, { ok: true, id: "id-b" }], sent: true });
  });

  it("un dépôt échoue : aucun message envoyé, résultat par fichier pour marquer la puce", async () => {
    let sent = false;
    const out = await sendWithFiles({
      files: ["ok.pdf", "gros.pdf"],
      ensureConversation: async () => "c2",
      upload: async (_c, f): Promise<UploadResult> => (f === "ok.pdf" ? { ok: true, id: "x" } : { ok: false, code: "FILE_TOO_LARGE" }),
      send: async () => { sent = true; },
    });
    assert.equal(sent, false);
    assert.equal(out.sent, false);
    assert.deepEqual(out.results, [{ ok: true, id: "x" }, { ok: false, code: "FILE_TOO_LARGE" }]);
  });

  it("uploadConversationFile : corps brut, nom encodé, codes serveur et coupure réseau", async () => {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const reply = (status: number, body: unknown) => async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return new Response(JSON.stringify(body), { status });
    };
    const file = new File(["bonjour"], "devis été.txt");
    assert.deepEqual(await uploadConversationFile(reply(201, { ok: true, file: { id: "f1" } }), "c/1", file), { ok: true, id: "f1" });
    assert.equal(seen[0]!.url, "/api/conversations/c%2F1/files");
    assert.equal((seen[0]!.init.headers as Record<string, string>)["x-file-name"], "devis%20%C3%A9t%C3%A9.txt");
    assert.equal(seen[0]!.init.body, file);
    assert.deepEqual(await uploadConversationFile(reply(415, { code: "FILE_TYPE_REFUSED" }), "c", file), { ok: false, code: "FILE_TYPE_REFUSED" });
    assert.deepEqual(await uploadConversationFile(reply(502, "<html>"), "c", file), { ok: false, code: "UPLOAD_FAILED" });
    const down = async () => { throw new TypeError("fetch failed"); };
    assert.deepEqual(await uploadConversationFile(down, "c", file), { ok: false, code: "NETWORK_ERROR" });
  });
});
