// PR-OMEGA PR-2 — tests catalog + budget + service (mock mode).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-media-test.sqlite";
delete process.env.FAL_KEY;
delete process.env.FAL_API_KEY;

const cat = await import("./catalog.ts");
const bud = await import("./budget.ts");
const svc = await import("./service.ts");
const fal = await import("./fal_client.ts");
const mediaBootstrap = await import("./bootstrap.ts");
const toolRegistry = await import("../mcp/gateway/tools_registry.ts");
const agentTools = await import("../agentic/tool_specs.ts");

beforeEach(() => {
  process.env.NODE_ENV = "test";
  process.env.BOBY_MEDIA_TEST_MOCK = "1";
  delete process.env.FAL_KEY;
  bud._resetForTest();
  svc._resetForTest();
  mediaBootstrap._resetBootstrapForTest();
  toolRegistry._resetForTest();
});

test("catalog listAllModels >= 13 models", () => {
  const all = cat.listAllModels();
  assert.ok(all.length >= 13, `expected >=13, got ${all.length}`);
});

test("catalog excludes Sora 2/2.5 (discontinued)", () => {
  const all = cat.listAllModels();
  const sora = all.filter((m) =>
    /sora/i.test(m.id) || /sora/i.test(m.display_name),
  );
  assert.equal(sora.length, 0, "Sora doit être absent du catalogue");
});

test("catalog includes Veo 3.1 + Flux 2 + Imagen 4", () => {
  assert.ok(cat.getModel("fal.veo-3-1"));
  assert.ok(cat.getModel("fal.flux-2"));
  assert.ok(cat.getModel("fal.imagen-4"));
});

test("bootstrap garde les modèles média PENDING tant que le dispatcher ne les exécute pas", () => {
  const result = mediaBootstrap.bootstrapMediaModels();
  assert.equal(result.count, cat.listAllModels().length);
  const mediaEntries = toolRegistry.listAll().filter((entry) => entry.server_id === "media");
  assert.equal(mediaEntries.length, result.count);
  assert.ok(mediaEntries.every((entry) => entry.install_status === "pending"));
  assert.equal(
    agentTools.selectReadyTools(1_000).some((entry) => entry.server_id === "media"),
    false,
  );
});

test("fal client mock requires explicit test opt-in", () => {
  assert.equal(fal.isMockMode(), true);
});

test("budget default = $10/day, $200/month", () => {
  const b = bud.getBudget("bibi");
  assert.equal(b.daily_cap_usd, 10);
  assert.equal(b.monthly_cap_usd, 200);
  assert.equal(b.spent_today_usd, 0);
});

test("budget setCaps updates daily + monthly", () => {
  const b = bud.setCaps("bibi", { daily_cap_usd: 5, monthly_cap_usd: 50 });
  assert.equal(b.daily_cap_usd, 5);
  assert.equal(b.monthly_cap_usd, 50);
});

test("budget recordSpend accumulates", () => {
  bud.recordSpend("bibi", 1.5);
  bud.recordSpend("bibi", 2.0);
  const b = bud.getBudget("bibi");
  assert.equal(b.spent_today_usd, 3.5);
  assert.equal(b.spent_month_usd, 3.5);
});

test("budget checkBudget rejects over daily cap", () => {
  bud.setCaps("bibi", { daily_cap_usd: 5, monthly_cap_usd: 100 });
  bud.recordSpend("bibi", 4);
  const c = bud.checkBudget("bibi", 2);
  assert.equal(c.allow, false);
  assert.match(c.reason ?? "", /daily cap exceeded/);
});

test("budget checkBudget rejects over monthly cap", () => {
  bud.setCaps("bibi", { daily_cap_usd: 100, monthly_cap_usd: 5 });
  bud.recordSpend("bibi", 4);
  const c = bud.checkBudget("bibi", 2);
  assert.equal(c.allow, false);
  assert.match(c.reason ?? "", /monthly cap exceeded/);
});

test("budget reserveSpend : débite atomiquement et refuse au-delà du cap (fix TOCTOU)", () => {
  bud.setCaps("bibi", { daily_cap_usd: 5, monthly_cap_usd: 100 });
  const r1 = bud.reserveSpend("bibi", 3);
  assert.equal(r1.allow, true);
  assert.equal(bud.getBudget("bibi").spent_today_usd, 3);
  // 2e réservation qui dépasserait le cap (3+3 > 5) → refus SANS débit.
  const r2 = bud.reserveSpend("bibi", 3);
  assert.equal(r2.allow, false);
  assert.match(r2.reason ?? "", /daily cap exceeded/);
  assert.equal(bud.getBudget("bibi").spent_today_usd, 3, "aucun débit sur réservation refusée");
});

test("budget refundSpend : rembourse et clampe à 0", () => {
  bud.setCaps("bibi", { daily_cap_usd: 100, monthly_cap_usd: 100 });
  bud.reserveSpend("bibi", 4);
  bud.refundSpend("bibi", 4);
  assert.equal(bud.getBudget("bibi").spent_today_usd, 0);
  bud.refundSpend("bibi", 4); // double-refund ne descend pas sous 0
  assert.equal(bud.getBudget("bibi").spent_today_usd, 0);
});

test("service.generate simulation is labelled and costs zero", async () => {
  bud.setCaps("bibi", { daily_cap_usd: 100, monthly_cap_usd: 100 });
  const g = await svc.generate({
    user_id: "bibi",
    model_id: "fal.flux-2",
    prompt: "a cat astronaut",
  });
  assert.equal(g.user_id, "bibi");
  assert.equal(g.tool_id, "fal.flux-2");
  assert.equal(g.media_type, "image");
  assert.equal(g.prompt, "a cat astronaut");
  assert.equal(g.provider, "fal");
  // Une simulation n’est jamais une livraison.
  assert.equal(g.status, "simulated");
  assert.equal(g.output_path, null);
  // Aucun coût réel ni réservation pour une simulation.
  assert.equal(g.cost_usd, 0);
});

test("service.generate unknown model throws", async () => {
  await assert.rejects(
    () => svc.generate({ user_id: "bibi", model_id: "nope", prompt: "x" }),
    /unknown model/,
  );
});

test("service.generate exceeded budget throws budget:", async () => {
  delete process.env.BOBY_MEDIA_TEST_MOCK;
  process.env.FAL_KEY = "fixture-never-called-budget-refuses";
  bud.setCaps("bibi", { daily_cap_usd: 0.01, monthly_cap_usd: 100 });
  await assert.rejects(
    () =>
      svc.generate({
        user_id: "bibi",
        model_id: "fal.flux-2",
        prompt: "x",
      }),
    /budget/,
  );
});

test("service.listGenerations returns most recent first", async () => {
  bud.setCaps("bibi", { daily_cap_usd: 100, monthly_cap_usd: 100 });
  await svc.generate({ user_id: "bibi", model_id: "fal.flux-2", prompt: "first" });
  await new Promise((r) => setTimeout(r, 50));
  await svc.generate({ user_id: "bibi", model_id: "fal.flux-2", prompt: "second" });
  const list = svc.listGenerations("bibi");
  assert.equal(list.length, 2);
  assert.equal(list[0].prompt, "second");
});


test("routes média : fournisseur absent, modèle inconnu et budget refusé ne créent rien", async () => {
  const {default: Fastify}=await import("fastify");
  const {registerMediaRoutes}=await import("./routes.ts");
  const app=Fastify();registerMediaRoutes(app);
  const request=(model_id:string)=>app.inject({method:"POST",url:"/api/media/generate",payload:{model_id,prompt:"fixture"}});
  const original=globalThis.fetch;
  globalThis.fetch=async()=>{throw new Error("aucun accès réseau autorisé par cette fixture");};
  try {
   delete process.env.BOBY_MEDIA_TEST_MOCK;
   assert.equal((await request("fal.flux-2")).statusCode,503);
   assert.equal((await request("unknown-fixture")).statusCode,404);
   process.env.FAL_KEY="fixture-no-network";
   bud.setCaps("bibi",{daily_cap_usd:0,monthly_cap_usd:0});
   assert.equal((await request("fal.flux-2")).statusCode,402);
   assert.deepEqual(svc.listGenerations("bibi"),[]);
   assert.equal(bud.getBudget("bibi").spent_today_usd,0);
  } finally {globalThis.fetch=original;await app.close();}
});

test("un média non téléchargeable échoue et rembourse la réservation sans livraison", async () => {
  delete process.env.BOBY_MEDIA_TEST_MOCK;process.env.FAL_KEY="fixture-no-network";
  const original=globalThis.fetch;
  try {
   for (const artifact of ["data:image/png;base64,AA==","https://fixture.invalid/media.png"]) {
    let calls=0;
    globalThis.fetch=async(input,init)=>{
     calls++;
     const url=String(input);
     if(url.startsWith("https://queue.fal.run/"))return Response.json(init?.method==="POST"?{request_id:"fixture",status:"COMPLETED"}:{images:[{url:artifact}]});
     assert.equal(url,artifact);throw new Error("fixture download unavailable");
    };
    const row=await svc.generate({user_id:"bibi",model_id:"fal.flux-2",prompt:"fixture"});
    const deadline=Date.now()+2000;
    while(svc.getGeneration(row.id)?.status!=="failed"||bud.getBudget("bibi").spent_today_usd!==0){
     assert.ok(Date.now()<deadline,"échec et remboursement doivent terminer");await new Promise(r=>setTimeout(r,10));
    }
    const final=svc.getGeneration(row.id)!;
    assert.equal(final.status,"failed");assert.equal(final.output_path,null);
    assert.match(final.error??"",artifact.startsWith("data:")?/invalid media URL/:/download/);
    assert.ok(calls>=2);assert.equal(bud.getBudget("bibi").spent_month_usd,0);
   }
  }finally{globalThis.fetch=original;}
});


test("routes média : erreur SQLite renvoie 500 et rembourse sans appel fournisseur", async () => {
  const {default: Fastify}=await import("fastify");
  const {registerMediaRoutes}=await import("./routes.ts");
  const {db}=await import("../db.ts");
  const app=Fastify();registerMediaRoutes(app);
  delete process.env.BOBY_MEDIA_TEST_MOCK;process.env.FAL_KEY="fixture-no-network";
  let calls=0;const original=globalThis.fetch;
  globalThis.fetch=async()=>{calls++;throw new Error("forbidden fixture network");};
  db.exec("CREATE TEMP TRIGGER fixture_media_insert_failure BEFORE INSERT ON media_generations BEGIN SELECT RAISE(ABORT, 'fixture media write failure'); END;");
  try {
    const response=await app.inject({method:"POST",url:"/api/media/generate",payload:{model_id:"fal.flux-2",prompt:"fixture"}});
    assert.equal(response.statusCode,500);assert.match(response.json().error,/fixture media write failure/);
    assert.equal(calls,0);assert.equal(bud.getBudget("bibi").spent_today_usd,0);
    assert.deepEqual(svc.listGenerations("bibi"),[]);
  } finally {db.exec("DROP TRIGGER fixture_media_insert_failure");globalThis.fetch=original;await app.close();}
});
