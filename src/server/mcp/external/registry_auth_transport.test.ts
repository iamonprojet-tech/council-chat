// Garde « aucun secret MCP en clair sur le réseau » : elle est purement locale
// (aucune résolution DNS) et doit décider AVANT tout stockage ou toute sonde.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-mcp-registry-auth-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const registry = await import(
  "./registry_table.ts"
);
const { db } = await import("../../db.ts");
const { encryptValue } = await import("../gateway/credentials.ts");

after(() => {
  rmSync(TMP, { recursive: true, force: true });
});

describe("MCP externe — transport des serveurs authentifiés", () => {
  it("ne persiste pas un jeton réduit à des espaces", () => {
    registry._resetMcpExternalServersForTest();
    const saved = registry.upsertMcpExternalServer({
      id: "blank-token",
      name: "Blank token",
      transport: "http",
      endpoint: "https://mcp.example.com/rpc",
      auth_token: "   ",
      install_status: "pending",
    });
    assert.equal(saved.auth_token_b64, null);
    assert.equal(registry.publicMcpExternalServer(saved).has_auth_token, false);
  });

  it("n'annonce pas un ancien jeton chiffré vide ou illisible comme présent", () => {
    registry._resetMcpExternalServersForTest();
    const saved = registry.upsertMcpExternalServer({
      id: "legacy-token",
      name: "Legacy token",
      transport: "http",
      endpoint: "https://mcp.example.com/rpc",
      auth_token: "local-test-token",
      install_status: "pending",
    });
    assert.equal(registry.publicMcpExternalServer(saved).has_auth_token, true);

    const blankEnvelope = Buffer.from(JSON.stringify(encryptValue("   ")), "utf8").toString("base64");
    db.prepare("UPDATE mcp_external_servers SET auth_token_b64=? WHERE id=?")
      .run(blankEnvelope, saved.id);
    assert.equal(
      registry.publicMcpExternalServer(registry.getMcpExternalServer(saved.id)!).has_auth_token,
      false,
    );

    db.prepare("UPDATE mcp_external_servers SET auth_token_b64=? WHERE id=?")
      .run("ciphertext-illisible", saved.id);
    assert.equal(
      registry.publicMcpExternalServer(registry.getMcpExternalServer(saved.id)!).has_auth_token,
      false,
    );
  });

  it("refuse un endpoint authentifié qui n'est même pas une URL", () => {
    // Sans cette garde, un endpoint non parsable serait stocké AVEC son secret
    // et la vérification HTTPS ci-dessous ne s'appliquerait jamais.
    assert.throws(
      () => registry.assertSecureMcpExternalAuthTransport({
        id: "linear",
        transport: "http",
        endpoint: "pas-une-url",
        hasStaticAuth: true,
      }),
      /endpoint MCP authentifié invalide/,
    );
    // Contre-épreuve 1 : la même URL invalide SANS credential est tolérée
    // (rien à protéger, la garde ne doit pas élargir son périmètre).
    assert.doesNotThrow(() => registry.assertSecureMcpExternalAuthTransport({
      id: "linear",
      transport: "http",
      endpoint: "pas-une-url",
      hasStaticAuth: false,
    }));
    // Contre-épreuve 2 : une URL valide mais en clair reste refusée.
    assert.throws(
      () => registry.assertSecureMcpExternalAuthTransport({
        id: "linear",
        transport: "http",
        endpoint: "http://mcp.example.com/rpc",
        hasStaticAuth: true,
      }),
      /HTTPS requis pour tout serveur MCP authentifié/,
    );
  });

  it("conserve le token stocké quand un upsert ultérieur n'en fournit aucun", () => {
    registry._resetMcpExternalServersForTest();
    registry.upsertMcpExternalServer({
      id: "linear",
      name: "Linear",
      transport: "http",
      endpoint: "https://mcp.example.com/rpc",
      auth_token: "token-initial",
      install_status: "pending",
    });
    const stored = registry.getMcpExternalServer("linear");
    assert.ok(stored?.auth_token_b64, "le premier upsert doit stocker le token");

    // Second upsert SANS auth_token : le serveur reste porteur d'un credential,
    // donc la garde HTTPS doit continuer de s'appliquer. Un `hasStaticAuth`
    // calculé à false ici rouvrirait la porte au HTTP en clair.
    registry.upsertMcpExternalServer({
      id: "linear",
      name: "Linear renommé",
      transport: "http",
      endpoint: "https://mcp.example.com/rpc2",
      install_status: "ready",
    });
    const after2 = registry.getMcpExternalServer("linear");
    assert.equal(after2?.auth_token_b64, stored.auth_token_b64, "token conservé");
    assert.equal(after2?.endpoint, "https://mcp.example.com/rpc2");

    // Preuve directe de la conséquence : repasser ce serveur en HTTP est refusé
    // alors même que l'appelant ne fournit plus de token.
    assert.throws(
      () => registry.upsertMcpExternalServer({
        id: "linear",
        name: "Linear",
        transport: "http",
        endpoint: "http://mcp.example.com/rpc",
        install_status: "ready",
      }),
      /HTTPS requis pour tout serveur MCP authentifié/,
    );
  });
});
