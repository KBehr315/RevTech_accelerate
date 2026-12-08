// Who pays for a client's AI use (00113): RevTech's connections and a client's
// own are never mixed, only Platform Administrators change who pays, and the
// usage report is theirs alone.

import { beforeAll, describe, expect, it } from 'vitest';
import { as, createDb, makeProfile, sql } from './harness.js';

let db;
const p = {};
const c = {};
const ai = {};

beforeAll(async () => {
  db = await createDb();
  p.admin = await makeProfile(db, 'admin@revtech.consulting');
  await sql(db, `insert into platform_role_grants (profile_id, role) values ($1, 'platform_admin')`, [p.admin]);

  const client = async (slug) =>
    (await sql(db, `insert into clients (name, slug) values ($1, $2) returning id`, [slug[0].toUpperCase() + slug.slice(1), slug]))[0].id;
  c.meridian = await client('meridian');
  c.calder = await client('calder');

  const provider = async (name, owner = null) =>
    (await sql(db,
      `insert into ai_providers (name, kind, config, max_classification, is_enabled, owner_client_id)
       values ($1, 'anthropic', '{"model": "m"}', 'client_confidential', true, $2) returning id`, [name, owner]))[0].id;
  ai.revtech = await provider('Claude (RevTech)');
  ai.meridian = await provider('Claude (Meridian account)', c.meridian);
  ai.calder = await provider('Azure OpenAI (Calder account)', c.calder);

  const member = async (email, clientId, roles) => {
    const id = await makeProfile(db, email);
    await sql(db, `insert into client_memberships (client_id, profile_id, roles) values ($1, $2, $3)`, [clientId, id, roles]);
    return id;
  };
  p.ctaMeridian = await member('cta@meridian.example', c.meridian, ['client_training_admin']);
  p.ctaCalder = await member('cta@calder.example', c.calder, ['client_training_admin']);

  await sql(db, `update clients set allowed_ai_providers = array[$1::uuid] where id in ($2, $3)`, [ai.revtech, c.meridian, c.calder]);
}, 30_000);

const route = (profile, clientId, providerId = null) =>
  as(db, profile)('select name from ai_route($1, $2, $3)', [clientId, 'internal', providerId]);

describe('who pays', () => {
  it('starts with RevTech paying, using only RevTech connections', async () => {
    expect(await route(p.ctaMeridian, c.meridian)).toEqual([{ name: 'Claude (RevTech)' }]);
    await expect(
      as(db, p.ctaMeridian)(`update clients set allowed_ai_providers = array[$1::uuid] where id = $2`, [ai.meridian, c.meridian]),
    ).rejects.toThrow(/RevTech's AI account/);
  });

  it("doesn't let a client's own administrators change who pays", async () => {
    await expect(as(db, p.ctaMeridian)(`update clients set ai_billing = 'revtech' where id = $1`, [c.meridian])).rejects.toThrow(/permission denied/);
    await expect(as(db, p.ctaMeridian)('select set_client_ai_billing($1, $2)', [c.meridian, 'client'])).rejects.toThrow(/Platform Administrator/);
  });

  it("switches a client to its own account, and never back onto RevTech's", async () => {
    const [row] = await as(db, p.admin)('select (set_client_ai_billing($1, $2)).*', [c.meridian, 'client']);
    expect(row.ai_billing).toBe('client');
    expect(row.allowed_ai_providers).toEqual([ai.meridian]);
    expect(await route(p.ctaMeridian, c.meridian)).toEqual([{ name: 'Claude (Meridian account)' }]);

    await expect(
      as(db, p.ctaMeridian)(`update clients set allowed_ai_providers = array[$1::uuid, $2::uuid] where id = $3`, [ai.meridian, ai.revtech, c.meridian]),
    ).rejects.toThrow(/its own account/);
    await expect(
      as(db, p.ctaMeridian)(`update clients set allowed_ai_providers = array[$1::uuid] where id = $2`, [ai.calder, c.meridian]),
    ).rejects.toThrow();

    // Its own connection switched off: a clear refusal, not RevTech's key.
    await sql(db, 'update ai_providers set is_enabled = false where id = $1', [ai.meridian]);
    await sql(db, `update clients set allowed_ai_providers = '{}' where id = $1`, [c.meridian]);
    await expect(route(p.ctaMeridian, c.meridian)).rejects.toThrow(/pays for its own AI use/);
    await sql(db, 'update ai_providers set is_enabled = true where id = $1', [ai.meridian]);
    await sql(db, `update clients set allowed_ai_providers = array[$1::uuid] where id = $2`, [ai.meridian, c.meridian]);
  });

  it("keeps a client's own connection out of everyone else's work", async () => {
    expect(await route(p.ctaCalder, c.calder)).toEqual([{ name: 'Claude (RevTech)' }]);
    await expect(route(p.ctaCalder, c.calder, ai.meridian)).rejects.toThrow(/No enabled AI provider/);
    // Platform-level work uses RevTech's, unless an administrator tests a named connection.
    expect(await route(p.admin, null)).toEqual([{ name: 'Claude (RevTech)' }]);
    expect(await route(p.admin, null, ai.meridian)).toEqual([{ name: 'Claude (Meridian account)' }]);
  });

  it("shows client administrators RevTech's connections and their own, not other clients'", async () => {
    const seen = async (profile) => (await as(db, profile)('select name from ai_providers order by name')).map((r) => r.name);
    expect(await seen(p.ctaMeridian)).toEqual(['Claude (Meridian account)', 'Claude (RevTech)']);
    expect(await seen(p.ctaCalder)).toEqual(['Azure OpenAI (Calder account)', 'Claude (RevTech)']);
  });

  it("won't move a connection to another owner while a client relies on it", async () => {
    await expect(as(db, p.admin)('update ai_providers set owner_client_id = $1 where id = $2', [c.calder, ai.meridian])).rejects.toThrow(/Meridian/);
    await expect(as(db, p.admin)('update ai_providers set owner_client_id = $1 where id = $2', [c.calder, ai.revtech])).rejects.toThrow(/Calder/);
  });

  it('switching back to RevTech picks up its connections again', async () => {
    const [row] = await as(db, p.admin)('select (set_client_ai_billing($1, $2)).*', [c.meridian, 'revtech']);
    expect(row.allowed_ai_providers).toEqual([ai.revtech]);
    const [audit] = await sql(db, `select details from audit_events where action = 'client.ai_billing' order by at desc limit 1`);
    expect(audit.details.ai_billing).toBe('revtech');
  });
});

describe('usage report', () => {
  it('totals calls and tokens by month, client and connection, for Platform Administrators only', async () => {
    const call = (clientId, providerId, outcome, input, output, at) =>
      sql(db,
        `insert into ai_calls (client_id, provider_id, purpose, classification, outcome, input_tokens, output_tokens, created_at)
         values ($1, $2, 'training_draft', 'internal', $3, $4, $5, $6)`, [clientId, providerId, outcome, input, output, at]);
    await call(c.calder, ai.revtech, 'succeeded', 1000, 500, '2026-11-03T10:00:00Z');
    await call(c.calder, ai.revtech, 'succeeded', 2000, 700, '2026-11-20T10:00:00Z');
    await call(c.calder, ai.revtech, 'failed', null, null, '2026-11-21T10:00:00Z');
    await call(c.meridian, ai.meridian, 'succeeded', 300, 100, '2026-12-01T10:00:00Z');

    const rows = await as(db, p.admin)(`select * from ai_usage_report('2026-11-01', '2026-12-31')`);
    const calder = rows.find((r) => r.client_name === 'Calder');
    expect(calder).toMatchObject({ provider_owner: 'RevTech', calls: 3, succeeded: 2, not_succeeded: 1, input_tokens: 3000, output_tokens: 1200 });
    expect(calder.month).toBe('2026-11');
    expect(rows.find((r) => r.client_name === 'Meridian')).toMatchObject({ provider_owner: 'Meridian', calls: 1, input_tokens: 300 });

    expect(await as(db, p.admin)(`select * from ai_usage_report('2026-10-01', '2026-10-31')`)).toEqual([]);
    await expect(as(db, p.ctaCalder)(`select * from ai_usage_report('2026-11-01', '2026-12-31')`)).rejects.toThrow(/Platform Administrator/);
  });
});
