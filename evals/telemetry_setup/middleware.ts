import { FastifyPluginAsync } from 'fastify';
import fp from 'fastify-plugin';
import * as fs from 'fs/promises';
import * as path from 'path';

interface TelemetryConfig {
    db: any; // Database connection (sqlite/better-sqlite3)
    costTablePath: string;
}

const telemetryMiddleware: FastifyPluginAsync<TelemetryConfig> = async (fastify, opts) => {
    const costTable = JSON.parse(await fs.readFile(opts.costTablePath, 'utf-8'));

    fastify.addHook('onRequest', async (request, reply) => {
        (request as any).startTime = Date.now();
    });

    fastify.addHook('onResponse', async (request, reply) => {
        const duration = Date.now() - (request as any).startTime;
        const payload = (request as any).ai_metadata; // Assumed populated by orchestrator

        if (!payload) return;

        try {
            const { model, mode, projectId, tokensIn, tokensOut, error } = payload;
            let cost = 0;
            if (costTable[model]) {
                cost = (tokensIn / 1_000_000 * costTable[model].input_per_1m) +
                       (tokensOut / 1_000_000 * costTable[model].output_per_1m);
            }

            // Async insert - do not wait to avoid blocking response
            opts.db.run(`
                INSERT INTO telemetry_events (ts, model, mode, project_id, tokens_in, tokens_out, latency_ms, cost_usd, error)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            `, [
                new Date().toISOString(),
                model,
                mode,
                projectId,
                tokensIn,
                tokensOut,
                duration,
                cost,
                error || null
            ], (err: any) => {
                if (err) fastify.log.error('Telemetry insert failed', err);
            });
        } catch (err) {
            fastify.log.error('Telemetry logging failed', err);
        }
    });
};

export default fp(telemetryMiddleware, { name: 'boby-telemetry' });
