process.env.CLAUDE_CLI_MODEL=process.argv[2]??'autopsy-local-v1';
const {upsertEntry}=await import('../../src/server/mcp/gateway/tools_registry.ts');
upsertEntry({tool_id:'fixture.confirm',server_id:'nonexistent-fixture',description:'Inert fixture for human confirmation',install_status:'ready',risk_level:'high',requires_confirm:true});
const {app}=await (await import('../../src/server/app.ts')).buildApp({port:31172,labIsolated:true,staticRoot:process.env.BOBY_WEB_DIST_DIR});
await app.listen({host:'127.0.0.1',port:31172});console.log('AUTOPSY_READY');
process.on('SIGTERM',async()=>{await app.close();process.exit(0);});
