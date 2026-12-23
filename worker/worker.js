// Сервер таймкодів: Cloudflare Worker + база D1.
// Потрібні: прив'язка D1 з іменем DB та секрет KEY.
const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type'
};

const reply = (data, status = 200) => Response.json(data, { status, headers: CORS });

export default {
    async fetch(request, env) {
        if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });

        if (!env.KEY || request.headers.get('Authorization') !== 'Bearer ' + env.KEY)
            return reply({ error: 'unauthorized' }, 401);

        if (new URL(request.url).pathname !== '/timeline') return reply({ error: 'not found' }, 404);

        await env.DB.prepare(
            'CREATE TABLE IF NOT EXISTS timeline (hash TEXT PRIMARY KEY, updated INTEGER NOT NULL, data TEXT NOT NULL)'
        ).run();

        if (request.method === 'GET') {
            const { results } = await env.DB.prepare('SELECT data FROM timeline').all();
            return reply({ items: results.map(row => JSON.parse(row.data)) });
        }

        if (request.method === 'POST') {
            let body;
            try { body = await request.json(); } catch { return reply({ error: 'bad json' }, 400); }

            const items = (Array.isArray(body && body.items) ? body.items : [])
                .filter(i => i && i.hash && Number.isFinite(i.updated))
                .slice(0, 200);

            // новіший запис перемагає
            const insert = env.DB.prepare(
                'INSERT INTO timeline (hash, updated, data) VALUES (?1, ?2, ?3) ' +
                'ON CONFLICT(hash) DO UPDATE SET updated = ?2, data = ?3 WHERE ?2 > timeline.updated'
            );
            if (items.length)
                await env.DB.batch(items.map(i => insert.bind(String(i.hash), i.updated, JSON.stringify(i))));

            return reply({ saved: items.length });
        }

        return reply({ error: 'method not allowed' }, 405);
    }
};
