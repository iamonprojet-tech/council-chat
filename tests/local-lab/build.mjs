import {spawnSync} from 'node:child_process';
import {cpSync} from 'node:fs';
const p=spawnSync(process.execPath,['node_modules/vite/bin/vite.js','build'],{stdio:'inherit',env:{...process.env,NODE_ENV:'production'}});
if(p.status!==0)process.exit(p.status??1);
cpSync('dist/web',process.env.BOBY_WEB_DIST_DIR,{recursive:true});
