// Local inspection only: the caller supplies the isolated fixture environment.
const {app}=await(await import('../../src/server/app.ts')).buildApp({port:31171,labIsolated:true,staticRoot:process.env.BOBY_WEB_DIST_DIR});
await app.listen({host:'127.0.0.1',port:31171});
console.log('LOCAL_PREVIEW http://127.0.0.1:31171 — deterministic fixture, no external providers');
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,async()=>{await app.close();process.exit(0);});
