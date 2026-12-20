-- Personal PINs, and outings visible only to the people listed on them.
-- Each person gets a PIN fingerprint, empty until they choose a PIN at their next sign-in.
-- Who can see an outing is worked out from its list of people (matched to sign-in names, ignoring case),
-- so no other table changes. Existing sessions end, so everyone chooses or enters their PIN once.

ALTER TABLE users ADD COLUMN pin_hash TEXT CHECK (pin_hash IS NULL OR length(pin_hash) BETWEEN 40 AND 200);

DELETE FROM sessions;
