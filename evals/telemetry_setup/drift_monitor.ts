import { Database } from 'sqlite3';

const db = new Database('boby.db');

async function getAvgScore(days: number): Promise<number> {
    return new Promise((resolve, reject) => {
        db.get(`
            SELECT AVG(eval_score) as avg
            FROM telemetry_events
            WHERE ts > datetime('now', '-${days} days') AND eval_score IS NOT NULL
        `, (err, row: any) => {
            if (err) reject(err);
            else resolve(row?.avg || 0);
        });
    });
}

async function monitorDrift() {
    console.log('--- Drift Monitoring Report ---');
    const baseline = await getAvgScore(30); // 30d baseline
    const recent = await getAvgScore(7);   // 7d recent

    console.log(`Baseline (30d): ${baseline.toFixed(4)}`);
    console.log(`Recent (7d):   ${recent.toFixed(4)}`);

    if (baseline > 0) {
        const diff = Math.abs(recent - baseline) / baseline;
        console.log(`Drift: ${(diff * 100).toFixed(2)}%`);

        if (diff > 0.10) {
            console.error('ALERT: Model drift exceeded 10% threshold!');
        } else {
            console.log('Status: STABLE');
        }
    } else {
        console.log('Status: Insufficient data for baseline.');
    }
}

async function weeklySnapshot() {
    // In a real scenario, this would run 50 regression questions and store results
    console.log('Taking weekly snapshot of baseline votes...');
    // Mock snapshot logic
    const domains = ['code', 'memory', 'reasoning', 'creative'];
    for (const domain of domains) {
        const score = 0.8 + Math.random() * 0.2;
        console.log(`Domain [${domain}]: Snapshot score ${score.toFixed(4)}`);
    }
}

if (process.argv[2] === 'snapshot') weeklySnapshot();
else monitorDrift();
