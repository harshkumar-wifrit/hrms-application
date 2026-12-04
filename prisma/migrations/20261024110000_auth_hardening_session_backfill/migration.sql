-- Spec 31 follow-up: "RefreshToken"."lastUsedAt" was added with DEFAULT CURRENT_TIMESTAMP, so every token that already
-- existed looked as though it had just been used — and every browser that was signed in before this release would have
-- been listed as an active session (and been given a fresh idle window) until the first idle timeout. A token is
-- issued when the session was last seen (each refresh issues the next), so its creation time is the right value.
UPDATE "RefreshToken" SET "lastUsedAt" = "createdAt";
