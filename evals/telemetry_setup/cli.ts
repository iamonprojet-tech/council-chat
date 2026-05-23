import { Database } from 'sqlite3'; // Indicative, adjust to project's DB lib

const db = new Database('boby.db');

async function query(sql: string, params: any[] = []): Promise<any[]> {
    return new Promise((resolve, reject) => {
        db.all(sql, params, (err, rows) => {
            if (err) reject(err);
            else resolve(rows);
        });
    });
}

function printTable(title: string, headers: string[], rows: any[][]) {
    console.log(`### ${title}\n`);
    console.log(`| ${headers.join(' | ')} |`);
    console.log(`| ${headers.map(() => '---').join(' | ')} |`);
    rows.forEach(row => {
        console.log(`| ${row.join(' | ')} |`);
    });
    console.log('\n');
}

async function weekly() {
    const rows = await query(`
        SELECT strftime('%Y-%W', ts) as week, COUNT(*) as calls, SUM(tokens_in + tokens_out) as total_tokens, SUM(cost_usd) as total_cost
        FROM telemetry_events
        GROUP BY week
        ORDER BY week DESC
        LIMIT 5
    `);
    printTable('Weekly Summary', ['Week', 'Calls', 'Tokens', 'Cost USD'], rows.map(r => [r.week, r.calls, r.total_tokens, r.total_cost.toFixed(4)]));
}

async function perIA() {
    const rows = await query(`
        SELECT model, COUNT(*) as calls, AVG(latency_ms) as avg_latency, SUM(cost_usd) as total_cost
        FROM telemetry_events
        GROUP BY model
        ORDER BY total_cost DESC
    `);
    printTable('Per-IA Usage', ['Model', 'Calls', 'Avg Latency (ms)', 'Total Cost USD'], rows.map(r => [r.model, r.calls, r.avg_latency.toFixed(0), r.total_cost.toFixed(4)]));
}

async function perMode() {
    const rows = await query(`
        SELECT mode, COUNT(*) as calls, AVG(eval_score) as avg_score
        FROM telemetry_events
        GROUP BY mode
        ORDER BY avg_score DESC
    `);
    printTable('Per-Mode Performance', ['Mode', 'Calls', 'Avg Eval Score'], rows.map(r => [r.mode, r.calls, r.avg_score ? r.avg_score.toFixed(2) : 'N/A']));
}

const cmd = process.argv[2];
if (cmd === 'weekly') weekly();
else if (cmd === 'per-ia') perIA();
else if (cmd === 'per-mode') perMode();
else console.log('Usage: boby telemetry [weekly|per-ia|per-mode]');
