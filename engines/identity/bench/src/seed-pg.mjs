import { ROLE_SEEDS } from "./catalog.mjs";

const BATCH = 1000;

function chunks(values, size = BATCH) {
  const out = [];

  for (let index = 0; index < values.length; index += size) {
    out.push(values.slice(index, index + size));
  }

  return out;
}

/** Siembra el plan con SQL por lotes; no usa el motor para que el setup no se confunda con la carga. */
export async function seedPg(client, plan, { passwordHash, tokens }) {
  const allUsers = [...plan.users, ...plan.spares];

  for (const batch of chunks(allUsers)) {
    await client.query(
      `insert into "user" (id, email, email_verified_at, status)
       select x.id, x.email, $3::timestamptz, 'active'
         from unnest($1::uuid[], $2::text[]) as x(id, email)`,
      [batch.map((u) => u.id), batch.map((u) => u.email), plan.now],
    );
    await client.query(
      `insert into credential (user_id, password_hash, algorithm)
       select x.id, $2, 'scrypt' from unnest($1::uuid[]) as x(id)`,
      [batch.map((u) => u.id), passwordHash],
    );
  }

  for (const batch of chunks(plan.companies)) {
    await client.query(
      `insert into company (id, name, slug, status)
       select x.id, x.name, x.slug, 'active'
         from unnest($1::uuid[], $2::text[], $3::text[]) as x(id, name, slug)`,
      [batch.map((c) => c.id), batch.map((c) => c.name), batch.map((c) => c.slug)],
    );
  }

  const roles = [];

  for (const company of plan.companies) {
    for (const seed of ROLE_SEEDS) {
      roles.push({
        id: company.roles[seed.name.toLowerCase()].id,
        companyId: company.id,
        name: seed.name,
        isSystem: seed.isSystem === true,
        permissionKeys: seed.permissionKeys,
      });
    }
  }

  for (const batch of chunks(roles)) {
    await client.query(
      `insert into role (id, company_id, name, is_system)
       select x.id, x.company_id, x.name, x.is_system
         from unnest($1::uuid[], $2::uuid[], $3::text[], $4::boolean[])
           as x(id, company_id, name, is_system)`,
      [
        batch.map((r) => r.id),
        batch.map((r) => r.companyId),
        batch.map((r) => r.name),
        batch.map((r) => r.isSystem),
      ],
    );
  }

  const rolePermissions = roles.flatMap((role) =>
    role.permissionKeys.map((key) => ({
      companyId: role.companyId,
      roleId: role.id,
      key,
    })),
  );

  for (const batch of chunks(rolePermissions)) {
    await client.query(
      `insert into role_permission (company_id, role_id, permission_key)
       select x.company_id, x.role_id, x.permission_key
         from unnest($1::uuid[], $2::uuid[], $3::text[])
           as x(company_id, role_id, permission_key)`,
      [batch.map((r) => r.companyId), batch.map((r) => r.roleId), batch.map((r) => r.key)],
    );
  }

  for (const batch of chunks(plan.users)) {
    await client.query(
      `insert into membership (id, company_id, user_id, status)
       select x.id, x.company_id, x.user_id, 'active'
         from unnest($1::uuid[], $2::uuid[], $3::uuid[])
           as x(id, company_id, user_id)`,
      [batch.map((u) => u.membershipId), batch.map((u) => u.companyId), batch.map((u) => u.id)],
    );
    await client.query(
      `insert into membership_role (company_id, membership_id, role_id)
       select x.company_id, x.membership_id, x.role_id
         from unnest($1::uuid[], $2::uuid[], $3::uuid[])
           as x(company_id, membership_id, role_id)`,
      [
        batch.map((u) => u.companyId),
        batch.map((u) => u.membershipId),
        batch.flatMap((u) => u.roleIds),
      ],
    );
  }

  const seededSessions = [
    ...plan.sessions.validate,
    ...plan.sessions.refresh,
    ...plan.sessions.revoke,
  ];
  const sessionRows = [];

  for (const session of seededSessions) {
    sessionRows.push({
      ...session,
      tokenHash: await tokens.hash(session.token),
    });
  }

  for (const batch of chunks(sessionRows)) {
    await client.query(
      `insert into session
         (id, user_id, company_id, token_hash, issued_at, expires_at, absolute_expires_at)
       select x.id, x.user_id, x.company_id, x.token_hash,
              x.issued_at, x.expires_at, x.absolute_expires_at
         from unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::text[],
                     $5::timestamptz[], $6::timestamptz[], $7::timestamptz[])
           as x(id, user_id, company_id, token_hash, issued_at, expires_at, absolute_expires_at)`,
      [
        batch.map((s) => s.id),
        batch.map((s) => s.userId),
        batch.map((s) => s.companyId),
        batch.map((s) => s.tokenHash),
        batch.map((s) => s.issuedAt),
        batch.map((s) => s.expiresAt),
        batch.map((s) => s.absoluteExpiresAt),
      ],
    );
  }

  const invitationRows = [];

  for (const invitation of plan.invitations) {
    invitationRows.push({
      id: invitation.id,
      company_id: invitation.companyId,
      email: invitation.email,
      token_hash: await tokens.hash(invitation.token),
      role_ids: invitation.roleIds,
      expires_at: invitation.expiresAt.toISOString(),
      invited_by_user_id: invitation.invitedByUserId,
    });
  }

  for (const batch of chunks(invitationRows)) {
    await client.query(
      `insert into invitation
         (id, company_id, email, token_hash, status, role_ids, expires_at, invited_by_user_id)
       select x.id, x.company_id, x.email, x.token_hash, 'pending',
              array(select value::uuid from jsonb_array_elements_text(x.role_ids)),
              x.expires_at, x.invited_by_user_id
         from jsonb_to_recordset($1::jsonb) as x(
           id uuid, company_id uuid, email text, token_hash text, role_ids jsonb,
           expires_at timestamptz, invited_by_user_id uuid
         )`,
      [JSON.stringify(batch)],
    );
  }
}
