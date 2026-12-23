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

        const url = new URL(request.url);
        if (url.pathname !== '/timeline') return reply({ error: 'not found' }, 404);

        let profile = (url.searchParams.get('profile') || '').slice(0, 40);

        await env.DB.prepare(
            'CREATE TABLE IF NOT EXISTS progress (profile TEXT NOT NULL, hash TEXT NOT NULL, updated INTEGER NOT NULL, ' +
            'data TEXT NOT NULL, PRIMARY KEY (profile, hash))'
        ).run();

        if (request.method === 'GET') {
            const { results } = await env.DB.prepare('SELECT data FROM progress WHERE profile = ?1').bind(profile || 'main').all();
            return reply({ items: results.map(row => JSON.parse(row.data)) });
        }

        if (request.method === 'POST') {
            let body;
            try { body = await request.json(); } catch { return reply({ error: 'bad json' }, 400); }

            profile = profile || String((body && body.profile) || 'main').slice(0, 40);

            const items = (Array.isArray(body && body.items) ? body.items : [])
                .filter(i => i && i.hash && Number.isFinite(i.updated))
                .slice(0, 200);

            // новіший запис перемагає
            const insert = env.DB.prepare(
                'INSERT INTO progress (profile, hash, updated, data) VALUES (?1, ?2, ?3, ?4) ' +
                'ON CONFLICT(profile, hash) DO UPDATE SET updated = ?3, data = ?4 WHERE ?3 > progress.updated'
            );
            if (items.length)
                await env.DB.batch(items.map(i => insert.bind(profile, String(i.hash), i.updated, JSON.stringify(i))));

            return reply({ saved: items.length });
        }

        return reply({ error: 'method not allowed' }, 405);
    }
};
