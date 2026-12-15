import assert from "node:assert/strict";

import { RequestPasswordReset, ResetPassword } from "@pazos-dev/identity-core";

import { adapterOf } from "./helpers/adapter.mjs";
import { integrationTest, withAdapterDatabase } from "./helpers/database.mjs";
import {
  T0,
  countWhere,
  fixedClock,
  fakeHasher,
  seedCredential,
  seedUser,
} from "./helpers/identity.mjs";

const NEW_PASSWORD = "new password after reset";

function requestReset(adapter, email) {
  return RequestPasswordReset.execute(
    adapter.userWork,
    adapter.users,
    adapter.challenges,
    adapter.tokens,
    fixedClock(T0),
    { email },
  );
}

integrationTest(
  "two concurrent requestPasswordReset calls leave exactly one live challenge and only its token works",
  async () => {
    await withAdapterDatabase(async ({ pool }) => {
      const adapter = adapterOf(pool);
      const user = await seedUser(pool);

      await seedCredential(pool, { userId: user.id });
      const [first, second] = await Promise.all([
        requestReset(adapter, user.email),
        requestReset(adapter, user.email),
      ]);

      assert.equal(typeof first.token, "string");
      assert.equal(typeof second.token, "string");
      assert.equal(
        await countWhere(
          pool,
          "identity_challenge",
          "user_id = $1 and purpose = 'reset_password' and consumed_at is null",
          [user.id],
        ),
        1,
        "only one live reset challenge remains",
      );

      const firstHash = await adapter.tokens.hash(first.token);
      const { rows } = await pool.query(
        `select token_hash from identity_challenge
          where user_id = $1 and purpose = 'reset_password' and consumed_at is null`,
        [user.id],
      );
      const liveHash = rows[0].token_hash;
      const loser = liveHash === firstHash ? second : first;

      await assert.rejects(
        () =>
          ResetPassword.execute(
            adapter.userWork,
            adapter.users,
            adapter.credentials,
            adapter.challenges,
            adapter.sessions,
            fakeHasher(),
            adapter.tokens,
            fixedClock(T0),
            { token: loser.token, newPassword: NEW_PASSWORD },
          ),
        (error) => error.name === "UnknownChallengeError",
      );

      const winner = liveHash === firstHash ? first : second;

      await ResetPassword.execute(
        adapter.userWork,
        adapter.users,
        adapter.credentials,
        adapter.challenges,
        adapter.sessions,
        fakeHasher(),
        adapter.tokens,
        fixedClock(T0),
        { token: winner.token, newPassword: NEW_PASSWORD },
      );
      assert.equal(
        await countWhere(
          pool,
          "identity_challenge",
          "user_id = $1 and purpose = 'reset_password' and consumed_at is null",
          [user.id],
        ),
        0,
      );
    });
  },
);
